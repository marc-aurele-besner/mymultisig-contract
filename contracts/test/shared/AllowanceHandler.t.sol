// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { VoteEncoding } from './VoteEncoding.t.sol';
import { Vm } from 'forge-std/Vm.sol';
import { MyMultiSigExtended } from '../../MyMultiSigExtended.sol';
import { MockERC20 } from '../../mocks/MockERC20.sol';
import { EthRejecter } from './mocks/EthRejecter.t.sol';

/// @title AllowanceHandler
/// @notice Foundry invariant handler for `execTransactionWithSpendingAllowance`.
///         Actors: the wallet owners (each with their own daily limit), a
///         non-owner and a delegate. Every spend is measured on the wallet's
///         real balances (ETH and an ERC-20 the wallet holds), not on the
///         wallet's own accounting, and compared with a ghost 24h window per
///         owner that follows the rollover rule documented on the wallet:
///         a window opens at the first allowance call after the previous one
///         expired, and lasts 24h.
contract AllowanceHandler {
  Vm internal constant vm = Vm(address(uint160(uint256(keccak256('hevm cheat code')))));

  uint256 internal constant PK_BASE = 0xA11CE000;
  uint256 internal constant OWNERS = 4;
  uint256 internal constant MIN_GAS = 30_000;

  bytes32 internal constant TYPEHASH_OP =
    keccak256(
      'Transaction(address to,uint256 value,bytes data,uint256 gas,uint96 nonce,uint256 validUntil,uint8 operation)'
    );
  bytes32 internal constant ALLOWANCE_TYPEHASH =
    keccak256('AllowanceTransaction(address to,uint256 value,bytes data,uint256 gas,uint96 nonce,uint256 validUntil)');

  struct Vote {
    address owner;
    bytes sig;
  }

  struct Spend {
    address to;
    uint256 value;
    bytes data;
    uint256 gas;
    uint256 validUntil;
    bytes sig;
    address caller;
    address signer;
  }

  MyMultiSigExtended public immutable wallet;
  MockERC20 public immutable token;
  bytes32 internal immutable domainSeparator;

  address[] internal _owners;
  address public outsider;
  address public delegate;
  address[] internal _recipients;
  address public rejecter;

  /// @dev Tokens minted to the wallet; nothing in this handler may move them.
  uint256 public tokenFloor;

  // Ghost window per owner (mirrors the documented rollover rule).
  mapping(address => uint256) public windowStart;
  mapping(address => uint256) public windowSpent;
  mapping(address => uint256) public maxWindowSpent;

  /// @dev Every call that returned without reverting bumped `allowanceNonce`.
  uint256 public completedCalls;
  uint256 public adminExecs;
  Spend[] internal _spends;
  mapping(bytes32 => uint256) public completedPerSignature;
  bytes32[] internal _signatureKeys;

  // Violation counters: every one must stay at zero.
  uint256 public tokenMoved; // wallet's token balance changed in an allowance call
  uint256 public tokenApproved; // an allowance call left a token approval behind
  uint256 public dataCallAccepted; // a call carrying calldata was accepted
  uint256 public unauthorizedSpend; // ETH left the wallet for a caller who is not the signing owner
  uint256 public spentWithoutLimit; // ETH left the wallet for an owner with no daily limit
  uint256 public overDailyLimit; // an owner's window spent more than the limit in force
  uint256 public selfOrModuleCall; // a call to the wallet itself was accepted
  uint256 public signatureReplayed; // the same signature completed twice

  // Reachability counters.
  uint256 public ethSpends; // calls that moved ETH
  uint256 public rejectedSpends; // calls where the inner call failed silently
  uint256 public blockedAttempts; // calls that reverted
  uint256 public cumulativeAttempts; // owner spends within the limit but above what the window had left

  constructor(MyMultiSigExtended wallet_, MockERC20 token_) {
    wallet = wallet_;
    token = token_;
    domainSeparator = keccak256(
      abi.encode(
        keccak256('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)'),
        keccak256(bytes(wallet_.name())),
        keccak256(bytes(wallet_.version())),
        block.chainid,
        address(wallet_)
      )
    );
    for (uint256 i; i < OWNERS; ++i) _owners.push(vm.addr(PK_BASE + i));
    outsider = vm.addr(PK_BASE + OWNERS);
    delegate = vm.addr(PK_BASE + OWNERS + 1);
    for (uint256 i; i < 3; ++i) _recipients.push(address(uint160(0xE000 + i)));
    rejecter = address(new EthRejecter());
    tokenFloor = token_.balanceOf(address(wallet_));
  }

  function owners() external view returns (address[] memory) {
    return _owners;
  }

  function actors() external view returns (address[] memory all) {
    all = new address[](OWNERS + 5);
    for (uint256 i; i < OWNERS; ++i) all[i] = _owners[i];
    all[OWNERS] = outsider;
    all[OWNERS + 1] = delegate;
    all[OWNERS + 2] = _recipients[0];
    all[OWNERS + 3] = _recipients[1];
    all[OWNERS + 4] = rejecter;
  }

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------

  /// @notice Owners (threshold-signed) set or clear one owner's daily limit.
  function setLimit(uint256 ownerSeed, uint256 limitSeed) external {
    address owner = _owners[ownerSeed % OWNERS];
    uint256 limit = limitSeed % 4 == 0 ? 0 : _b(limitSeed / 4, 0.01 ether, 5 ether);
    bytes memory data = abi.encodeCall(MyMultiSigExtended.setDailySpendingLimit, (owner, limit));
    uint256 nonce = wallet.nonce();
    bytes memory sigs = _thresholdSigs(address(wallet), 0, data, 300_000, nonce, ownerSeed);
    try wallet.execTransaction(address(wallet), 0, data, 300_000, nonce, 0, uint8(0), sigs) returns (bool) {
      ++adminExecs;
    } catch {}
  }

  /// @notice A plain ETH spend through the allowance path. The caller and the
  ///         signer are picked independently, so most calls are mismatched.
  function spend(
    uint256 callerSeed,
    uint256 signerSeed,
    uint256 recipientSeed,
    uint256 valueSeed,
    uint256 gasSeed,
    uint256 expirySeed
  ) external {
    address to = _recipientOf(recipientSeed);
    uint256 value = valueSeed % 5 == 0 ? 0 : _b(valueSeed / 5, 1, 6 ether);
    Spend memory s = _buildSpend(callerSeed, signerSeed, to, value, '', gasSeed, expirySeed);
    _spends.push(s);
    _submit(s);
  }

  /// @notice An owner submits their own spend, of at most their limit. `spend`
  ///         rarely gets the same owner to move ETH twice in one window; this
  ///         does, so that what the window already spent has to be counted.
  function spendAsOwner(uint256 ownerSeed, uint256 recipientSeed, uint256 valueSeed, uint256 gasSeed) external {
    uint256 i = ownerSeed % OWNERS;
    address owner = _owners[i];
    uint256 limit = wallet.dailySpendingLimit(owner);
    // An owner without a limit still tries, and must be refused.
    uint256 value = _b(valueSeed, 1, limit == 0 ? 1 ether : limit);
    bool windowOpen = windowStart[owner] != 0 && block.timestamp < windowStart[owner] + 1 days;
    if (limit > 0 && windowOpen && windowSpent[owner] + value > limit) ++cumulativeAttempts;
    Spend memory s = _buildSpend(i, i, _recipientOf(recipientSeed), value, '', gasSeed, 2);
    _spends.push(s);
    _submit(s);
  }

  /// @notice Tries to move a non-ETH asset (or hand out an approval) through
  ///         the allowance path with an otherwise valid owner signature.
  function spendWithData(uint256 ownerSeed, uint256 kind, uint256 amount, uint256 gasSeed) external {
    address recipient = _recipients[kind % _recipients.length];
    bytes memory data;
    uint256 k = kind % 4;
    if (k == 0) data = abi.encodeCall(token.transfer, (recipient, _b(amount, 0, tokenFloor)));
    else if (k == 1) data = abi.encodeCall(token.approve, (recipient, _b(amount, 1, tokenFloor)));
    else if (k == 2) data = abi.encodeCall(token.transferFrom, (address(wallet), recipient, _b(amount, 0, tokenFloor)));
    else data = hex'00';
    Spend memory s = _buildSpend(ownerSeed % OWNERS, ownerSeed % OWNERS, address(token), 0, data, gasSeed, 2);
    _spends.push(s);
    _submit(s);
  }

  /// @notice Same, aimed at the wallet itself (its own admin surface).
  function spendToWallet(uint256 ownerSeed, uint256 valueSeed) external {
    Spend memory s = _buildSpend(ownerSeed % OWNERS, ownerSeed % OWNERS, address(wallet), valueSeed % 2 ether, '', 100_000, 2);
    _spends.push(s);
    _submit(s);
  }

  /// @notice Re-submits an old allowance signature.
  function replay(uint256 idx, uint256 callerSeed) external {
    if (_spends.length == 0) return;
    Spend memory s = _spends[idx % _spends.length];
    s.caller = callerSeed % 2 == 0 ? s.caller : _owners[callerSeed % OWNERS];
    _submit(s);
  }

  function warp(uint256 secs) external {
    vm.warp(block.timestamp + _b(secs, 1, 2 days));
    vm.roll(block.number + 1);
  }

  /// @notice Mints more tokens to the wallet; the floor only ever goes up.
  function topUp(uint256 amount) external {
    uint256 a = _b(amount, 1, 1_000 ether);
    token.mint(address(wallet), a);
    tokenFloor += a;
    vm.deal(address(wallet), address(wallet).balance + 10 ether);
  }

  // ---------------------------------------------------------------------------
  // Submission and measurement
  // ---------------------------------------------------------------------------

  function _buildSpend(
    uint256 callerSeed,
    uint256 signerSeed,
    address to,
    uint256 value,
    bytes memory data,
    uint256 gasSeed,
    uint256 expirySeed
  ) internal view returns (Spend memory s) {
    s.to = to;
    s.value = value;
    s.data = data;
    s.gas = _b(gasSeed, MIN_GAS, 300_000);
    if (expirySeed % 6 == 0) s.validUntil = block.timestamp + 1 + (expirySeed / 6) % 2 days;
    else if (expirySeed % 6 == 1 && block.timestamp > 1) s.validUntil = block.timestamp - 1;
    s.caller = _callerOf(callerSeed);
    s.signer = _signerOf(signerSeed);
    bytes32 digest = _allowanceDigest(s, wallet.allowanceNonce());
    s.sig = _sign(s.signer, digest);
  }

  function _submit(Spend memory s) internal {
    address signer = s.signer;
    bool signerIsOwner = _isOwner(signer);
    bool authorized = signerIsOwner && s.caller == signer;
    uint256 limit = wallet.dailySpendingLimit(signer);
    uint256 ethBefore = address(wallet).balance;
    uint256 tokenBefore = token.balanceOf(address(wallet));
    uint256 nonceBefore = wallet.allowanceNonce();
    bytes32 sigKey = keccak256(abi.encode(s.to, s.value, s.data, s.gas, s.validUntil, s.sig));

    bool ok;
    vm.prank(s.caller);
    try wallet.execTransactionWithSpendingAllowance(s.to, s.value, s.data, s.gas, s.validUntil, s.sig) returns (bool) {
      ok = true;
    } catch {}

    // Whatever happened, the wallet's token balance must be untouched.
    if (token.balanceOf(address(wallet)) != tokenBefore) ++tokenMoved;
    address[] memory all = _allActors();
    for (uint256 i; i < all.length; ++i) {
      if (token.allowance(address(wallet), all[i]) != 0) ++tokenApproved;
    }

    if (!ok) {
      ++blockedAttempts;
      return;
    }

    ++completedCalls;
    if (wallet.allowanceNonce() != nonceBefore + 1) ++signatureReplayed;
    if (++completedPerSignature[sigKey] == 1) _signatureKeys.push(sigKey);
    if (completedPerSignature[sigKey] > 1) ++signatureReplayed;
    if (s.data.length != 0) ++dataCallAccepted;
    if (s.to == address(wallet)) ++selfOrModuleCall;

    uint256 spent = ethBefore - address(wallet).balance;
    if (spent > 0) {
      ++ethSpends;
      if (!authorized) ++unauthorizedSpend;
      if (limit == 0) ++spentWithoutLimit;
    } else if (s.value > 0 && authorized) {
      ++rejectedSpends;
    }

    // A call that got through the owner and limit checks (re)opens the window
    // when the previous one has expired, whether or not ETH moved.
    if (authorized && limit > 0) {
      if (windowStart[signer] == 0 || block.timestamp >= windowStart[signer] + 1 days) {
        windowStart[signer] = block.timestamp;
        windowSpent[signer] = 0;
      }
      windowSpent[signer] += spent;
      if (windowSpent[signer] > maxWindowSpent[signer]) maxWindowSpent[signer] = windowSpent[signer];
      // Only a call that moves ETH can overspend. A limit lowered below the
      // window's total leaves that total above it while nothing more may move.
      if (spent > 0 && windowSpent[signer] > limit) ++overDailyLimit;
    }
  }

  // ---------------------------------------------------------------------------
  // Hashing and signing
  // ---------------------------------------------------------------------------

  function _allowanceDigest(Spend memory s, uint256 nonce) internal view returns (bytes32) {
    bytes32 structHash = keccak256(
      abi.encode(ALLOWANCE_TYPEHASH, s.to, s.value, keccak256(s.data), s.gas, nonce, s.validUntil)
    );
    return keccak256(abi.encodePacked('\x19\x01', domainSeparator, structHash));
  }

  function _thresholdSigs(
    address to,
    uint256 value,
    bytes memory data,
    uint256 gas,
    uint256 nonce,
    uint256 seed
  ) internal view returns (bytes memory) {
    bytes32 structHash = keccak256(abi.encode(TYPEHASH_OP, to, value, keccak256(data), gas, nonce, uint256(0), uint8(0)));
    bytes32 digest = keccak256(abi.encodePacked('\x19\x01', domainSeparator, structHash));
    uint256 th = wallet.threshold();
    Vote[] memory votes = new Vote[](th);
    for (uint256 i; i < th; ++i) {
      address o = _owners[((seed % OWNERS) + i) % OWNERS];
      votes[i] = Vote(o, _sign(o, digest));
    }
    return VoteEncoding.sortVotes(abi.encode(votes));
  }

  function _sign(address signer, bytes32 digest) internal view returns (bytes memory) {
    (uint8 v, bytes32 r, bytes32 s) = vm.sign(_pk(signer), digest);
    return abi.encodePacked(r, s, v);
  }

  function _pk(address a) internal view returns (uint256) {
    for (uint256 i; i < OWNERS; ++i) if (_owners[i] == a) return PK_BASE + i;
    if (a == outsider) return PK_BASE + OWNERS;
    return PK_BASE + OWNERS + 1;
  }

  /// @dev Mostly a plain recipient, sometimes one that rejects ETH or the token.
  function _recipientOf(uint256 seed) internal view returns (address) {
    if (seed % 6 == 0) return rejecter;
    if (seed % 6 == 1) return address(token);
    return _recipients[seed % _recipients.length];
  }

  /// @dev The signing key: an owner or the outsider.
  function _signerOf(uint256 seed) internal view returns (address) {
    uint256 i = seed % (OWNERS + 1);
    return i == OWNERS ? outsider : _owners[i];
  }

  /// @dev The submitting account: an owner, the outsider or the delegate.
  function _callerOf(uint256 seed) internal view returns (address) {
    uint256 i = seed % (OWNERS + 2);
    if (i == OWNERS) return outsider;
    if (i == OWNERS + 1) return delegate;
    return _owners[i];
  }

  function _isOwner(address a) internal view returns (bool) {
    for (uint256 i; i < OWNERS; ++i) if (_owners[i] == a) return true;
    return false;
  }

  function _allActors() internal view returns (address[] memory all) {
    all = new address[](OWNERS + 2);
    for (uint256 i; i < OWNERS; ++i) all[i] = _owners[i];
    all[OWNERS] = outsider;
    all[OWNERS + 1] = delegate;
  }

  function _b(uint256 x, uint256 lo, uint256 hi) internal pure returns (uint256) {
    if (hi <= lo) return lo;
    return lo + (x % (hi - lo + 1));
  }
}
