// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { VoteEncoding } from './VoteEncoding.t.sol';
import { Vm } from 'forge-std/Vm.sol';
import { Signatures } from './signatures.t.sol';
import { MyMultiSig } from '../../MyMultiSig.sol';
import { MyMultiSigExtended } from '../../MyMultiSigExtended.sol';

/// @title MultiSigHandler
/// @notice Foundry invariant handler for `MyMultiSig` and `MyMultiSigExtended`.
///         The invariant runner only calls the external action functions below;
///         each action builds a payload, signs it with the keys of the CURRENT
///         owners, submits it through one of the wallet's entry points and
///         records what happened in an independent ghost model:
///           - the expected owner set, threshold and nonce,
///           - how many times every transaction hash / nonce executed,
///           - violation counters for anything that must never succeed.
///         The invariant contracts compare the wallet against that model.
/// @dev    Actors are bounded: the owners (and the candidates that can become
///         owners), one outsider that never becomes an owner, and two
///         delegates. Every key is derived from `PK_BASE`, so the handler can
///         always sign for whichever addresses currently own the wallet.
contract MultiSigHandler is Signatures {
  Vm internal constant vm = Vm(address(uint160(uint256(keccak256('hevm cheat code')))));

  uint256 internal constant PK_BASE = 0xA11CE000;
  uint256 internal constant CANDIDATES = 8;
  uint256 internal constant GAS = 300_000;
  address internal constant SENTINEL = address(0x1);

  bytes32 internal constant TYPEHASH =
    keccak256('Transaction(address to,uint256 value,bytes data,uint256 gas,uint96 nonce,uint256 validUntil)');
  bytes32 internal constant TYPEHASH_OP =
    keccak256(
      'Transaction(address to,uint256 value,bytes data,uint256 gas,uint96 nonce,uint256 validUntil,uint8 operation)'
    );

  enum Kind {
    Transfer,
    AddOwner,
    RemoveOwner,
    ReplaceOwner,
    ChangeThreshold,
    IncrementNonce,
    MarkNonceUsed,
    SetTimelock,
    SetDelegate
  }

  struct Vote {
    address owner;
    bytes sig;
  }

  struct Call {
    Kind kind;
    address a;
    address b;
    uint256 n;
  }

  struct Payload {
    Call call;
    address to;
    uint256 value;
    bytes data;
    uint256 nonce;
    uint256 validUntil;
    bytes32 hash;
    bytes sigs;
  }

  // ---------------------------------------------------------------------------
  // Wiring
  // ---------------------------------------------------------------------------
  MyMultiSig public immutable wallet;
  MyMultiSigExtended public immutable ext;
  bool public immutable extended;
  bytes32 internal immutable domainSeparator;

  mapping(address => uint256) internal pkOf;
  address[] internal _pool; // every address the handler can sign for
  address[] internal _recipients;
  address public outsider;
  address[2] internal _delegates;

  // ---------------------------------------------------------------------------
  // Ghost state
  // ---------------------------------------------------------------------------
  address[] internal _model; // expected owner set
  uint256 public modelThreshold;
  uint256 public modelNonce;
  uint256 public modelDelay;

  Payload[] internal _payloads;

  mapping(bytes32 => uint256) public execCount; // direct executions per hash
  mapping(bytes32 => uint256) public schedCount; // scheduleTransaction successes per hash
  mapping(bytes32 => uint256) public schedExecCount; // executeScheduled successes per hash
  mapping(bytes32 => uint256) internal scheduledTries; // executeScheduled attempts from runScheduled
  bytes32[] internal _hashes;
  mapping(bytes32 => bool) internal _hashSeen;
  mapping(bytes32 => bool) public approved; // some owner approveHash'd it on-chain

  mapping(uint256 => uint256) public nonceUse; // executions + schedules consumed at a nonce
  uint256[] internal _nonces;
  mapping(uint256 => bool) public markedUsed;

  // Violation counters: every one of them must stay at zero.
  uint256 public replayedHash;
  uint256 public reusedNonce;
  uint256 public staleNonceExecuted;
  uint256 public executedAfterMarked;
  uint256 public executedAfterExpiry;
  uint256 public quorumBypass;
  uint256 public unauthorizedAdmin;
  uint256 public scheduledWithoutSchedule;

  // Reachability counters (used by the sanity test, not by invariants).
  mapping(Kind => uint256) public kindOk;
  uint256 public ok_replayAttempts;
  uint256 public ok_schedules;
  uint256 public ok_scheduledRuns;
  uint256 public ok_takeovers;
  uint256 public ok_approvals;
  uint256 public ok_surplus;

  constructor(MyMultiSig wallet_, bool extended_) {
    wallet = wallet_;
    ext = MyMultiSigExtended(payable(address(wallet_)));
    extended = extended_;
    domainSeparator = keccak256(
      abi.encode(
        keccak256('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)'),
        keccak256(bytes(wallet_.name())),
        keccak256(bytes(wallet_.version())),
        block.chainid,
        address(wallet_)
      )
    );

    for (uint256 i; i < CANDIDATES + 3; ++i) {
      address a = vm.addr(PK_BASE + i);
      pkOf[a] = PK_BASE + i;
      _pool.push(a);
    }
    outsider = _pool[CANDIDATES];
    _delegates[0] = _pool[CANDIDATES + 1];
    _delegates[1] = _pool[CANDIDATES + 2];
    for (uint256 i; i < 4; ++i) _recipients.push(address(uint160(0xE000 + i)));

    address[] memory owners = wallet_.getOwners();
    for (uint256 i; i < owners.length; ++i) _model.push(owners[i]);
    modelThreshold = wallet_.threshold();
    modelNonce = wallet_.nonce();
  }

  // ---------------------------------------------------------------------------
  // Views for the invariant contracts
  // ---------------------------------------------------------------------------
  function modelOwners() external view returns (address[] memory) {
    return _model;
  }

  function pool() external view returns (address[] memory) {
    return _pool;
  }

  function hashesLength() external view returns (uint256) {
    return _hashes.length;
  }

  function hashAt(uint256 i) external view returns (bytes32) {
    return _hashes[i];
  }

  function noncesLength() external view returns (uint256) {
    return _nonces.length;
  }

  function nonceAt(uint256 i) external view returns (uint256) {
    return _nonces[i];
  }

  function payloadsLength() external view returns (uint256) {
    return _payloads.length;
  }

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------

  /// @notice A plain ETH transfer signed by `mode`-selected signers.
  function transfer(
    uint256 callerSeed,
    uint256 recipientSeed,
    uint256 amount,
    uint256 mode,
    uint256 nonceSkip,
    uint256 expirySeed
  ) external {
    Call memory c = Call(Kind.Transfer, address(0), address(0), _b(amount, 0, 0.01 ether));
    address to = _recipients[recipientSeed % _recipients.length];
    _run(c, to, c.n, '', callerSeed, mode, nonceSkip, expirySeed, false);
  }

  /// @notice A wallet-admin call (owners, threshold, nonce, timelock, delegate).
  function admin(
    uint256 kindSeed,
    uint256 aSeed,
    uint256 bSeed,
    uint256 n,
    uint256 callerSeed,
    uint256 mode,
    uint256 nonceSkip
  ) external {
    Call memory c = _buildAdminCall(kindSeed, aSeed, bSeed, n);
    bytes memory data = _adminData(c);
    bool slow = extended && ext.timelockDelay() > 0 && ext.isSensitiveSelector(bytes4(data));
    _run(c, address(wallet), 0, data, callerSeed, mode, nonceSkip, 0, slow);
  }

  /// @notice Re-submits a previously signed payload (same signatures, or fresh
  ///         ones from another signer set) through a chosen entry point.
  function replay(uint256 idx, uint256 callerSeed, uint256 how, uint256 signerSeed) external {
    if (_payloads.length == 0) return;
    Payload memory p = _payloads[idx % _payloads.length];
    ++ok_replayAttempts;
    uint256 route = how % 4;
    if (route == 1 || route == 2) p.sigs = _sigs(p.hash, 1, signerSeed);
    if (route == 3) {
      _executeScheduled(p, _actor(callerSeed));
      return;
    }
    _submit(p, _actor(callerSeed), route == 2 && extended, false, false, false);
  }

  /// @notice Executes scheduled-but-not-yet-executed payloads starting at
  ///         `idx` (at most three attempts), moving time to each ready
  ///         timestamp first. A payload whose own call keeps reverting is
  ///         dropped after three tries so it cannot starve the others.
  function runScheduled(uint256 idx, uint256 callerSeed) external {
    uint256 len = _payloads.length;
    uint256 attempts;
    for (uint256 i; i < len && attempts < 3; ++i) {
      Payload memory p = _payloads[((idx % len) + i) % len];
      if (schedCount[p.hash] == 0 || schedExecCount[p.hash] != 0 || scheduledTries[p.hash] >= 3) continue;
      ++attempts;
      ++scheduledTries[p.hash];
      uint256 readyAt = ext.scheduledReadyAt(p.hash);
      if (readyAt > block.timestamp && readyAt != type(uint256).max) vm.warp(readyAt);
      if (_executeScheduled(p, _actor(callerSeed))) return;
    }
  }

  /// @notice An owner approves a stored payload's hash on-chain.
  function approve(uint256 idx, uint256 ownerSeed) external {
    if (_payloads.length == 0) return;
    Payload memory p = _payloads[idx % _payloads.length];
    address owner = _model[ownerSeed % _model.length];
    vm.prank(owner);
    try wallet.approveHash(p.hash) {
      approved[p.hash] = true;
      ++ok_approvals;
    } catch {}
  }

  /// @notice A delegate tries to take over the ownership of an inactive owner.
  function takeOver(uint256 ownerSeed, uint256 delegateSeed, bool waitLongEnough) external {
    if (!extended) return;
    address owner = _model[ownerSeed % _model.length];
    address delegate = _delegates[delegateSeed % 2];
    // Prefer the owner this delegate is actually registered for.
    for (uint256 i; i < _model.length; ++i) {
      if (ext.ownerSettings(_model[i]).delegate == delegate) {
        owner = _model[i];
        break;
      }
    }
    if (waitLongEnough) {
      MyMultiSigExtended.OwnerSettings memory s = ext.ownerSettings(owner);
      uint256 readyAt = s.lastAction + s.transferInactiveOwnershipAfter + 1;
      if (readyAt > block.timestamp) vm.warp(readyAt);
    }
    address prev = _prevOwner(owner);
    vm.prank(delegate);
    try ext.takeOverOwnership(prev, owner) {
      _modelReplace(owner, delegate);
      ++ok_takeovers;
    } catch {}
  }

  /// @notice Anyone (an owner, the outsider, a delegate) calls an `onlyThis`
  ///         admin function directly instead of through a signed transaction.
  function adminDirect(uint256 callerSeed, uint256 kindSeed, uint256 aSeed, uint256 bSeed, uint256 n) external {
    Call memory c = _buildAdminCall(kindSeed, aSeed, bSeed, n);
    bytes memory data = _adminData(c);
    vm.prank(_actor(callerSeed));
    (bool ok, ) = address(wallet).call(data);
    if (ok) ++unauthorizedAdmin;
  }

  function warp(uint256 secs) external {
    vm.warp(block.timestamp + _b(secs, 1, 3 days));
    vm.roll(block.number + 1);
  }

  // ---------------------------------------------------------------------------
  // Submission pipeline
  // ---------------------------------------------------------------------------

  /// @dev Builds, signs and submits a fresh payload for `c`, then records it so
  ///      later actions can replay it.
  function _run(
    Call memory c,
    address to,
    uint256 value,
    bytes memory data,
    uint256 callerSeed,
    uint256 mode,
    uint256 nonceSkip,
    uint256 expirySeed,
    bool schedule
  ) internal {
    Payload memory p;
    p.call = c;
    p.to = to;
    p.value = value;
    p.data = data;
    p.nonce = wallet.nonce();
    // Extended wallets accept a later nonce on the direct route (a queue of
    // pre-signed transactions); scheduling is pinned to the current nonce.
    if (extended && !schedule && nonceSkip % 4 == 1) p.nonce += _b(nonceSkip / 4, 1, 3);
    // Step over nonces `markNonceAsUsed` invalidated so the run keeps moving.
    if (extended && !schedule) {
      for (uint256 i; i < 5 && ext.isNonceUsed(p.nonce); ++i) ++p.nonce;
    }
    uint256 e = expirySeed % 8;
    if (e == 0) p.validUntil = block.timestamp + 1 + (expirySeed / 8) % 2 days;
    else if (e == 1 && block.timestamp > 1) p.validUntil = block.timestamp - 1;
    // A schedule has to outlive the timelock delay and the clock warps in between.
    if (schedule && e == 0) p.validUntil += 30 days;
    p.hash = _txHash(p);
    mode = mode % 5;
    // Signer sets that cannot reach the threshold on their own (an on-chain
    // approval of the same hash is tracked separately in `approved`).
    bool underQuorum = mode == 2 || mode == 3 || (mode == 4 && wallet.threshold() > 1);
    p.sigs = _sigs(p.hash, mode, nonceSkip);
    _payloads.push(p);
    _submit(p, _actor(callerSeed), schedule, underQuorum, true, mode == 1);
  }

  /// @dev Sends `p` to the wallet and updates the ghost state on success.
  function _submit(
    Payload memory p,
    address caller,
    bool schedule,
    bool underQuorum,
    bool fresh,
    bool surplus
  ) internal {
    // Base wallets always execute at the current nonce, whatever was signed.
    uint256 usedNonce = extended ? p.nonce : wallet.nonce();
    bytes32 h = extended ? p.hash : _hashAt(p, usedNonce);
    if (!_dispatch(p, caller, schedule)) return;

    if (fresh && underQuorum && !approved[h]) ++quorumBypass;
    if (fresh && surplus) ++ok_surplus;
    _recordSuccess(p, schedule, usedNonce, h);

    // A scheduled call applies its effect when `executeScheduled` runs.
    if (!schedule) _applyCall(p.call);
  }

  /// @dev The wallet call itself. Returns whether it returned without reverting.
  function _dispatch(Payload memory p, address caller, bool schedule) internal returns (bool ok) {
    vm.prank(caller);
    if (schedule) {
      try
        ext.scheduleTransaction(p.to, p.value, p.data, GAS, p.nonce, p.validUntil, p.sigs)
      returns (bytes32) {
        ok = true;
      } catch {}
    } else if (extended) {
      try ext.execTransaction(p.to, p.value, p.data, GAS, p.nonce, p.validUntil, uint8(0), p.sigs) returns (bool) {
        ok = true;
      } catch {}
    } else if (p.validUntil == 0) {
      try wallet.execTransaction(p.to, p.value, p.data, GAS, p.sigs) returns (bool) {
        ok = true;
      } catch {}
    } else {
      try wallet.execTransaction(p.to, p.value, p.data, GAS, p.validUntil, p.sigs) returns (bool) {
        ok = true;
      } catch {}
    }
  }

  function _recordSuccess(Payload memory p, bool schedule, uint256 usedNonce, bytes32 h) internal {
    if (p.validUntil != 0 && block.timestamp > p.validUntil) ++executedAfterExpiry;
    _trackHash(h);
    if (schedule) {
      ++ok_schedules;
      if (++schedCount[h] > 1 || execCount[h] > 0) ++replayedHash;
    } else if (++execCount[h] > 1 || schedCount[h] > 0) {
      ++replayedHash;
    }
    if (nonceUse[usedNonce]++ == 0) _nonces.push(usedNonce);
    if (nonceUse[usedNonce] > 1) ++reusedNonce;
    if (markedUsed[usedNonce]) ++executedAfterMarked;
    if (usedNonce < modelNonce) ++staleNonceExecuted;
    modelNonce = usedNonce + 1;
  }

  function _executeScheduled(Payload memory p, address caller) internal returns (bool ran) {
    bytes32 h = p.hash;
    vm.prank(caller);
    try ext.executeScheduled(p.to, p.value, p.data, GAS, p.nonce, p.validUntil) returns (bool) {
      _trackHash(h);
      if (schedCount[h] == 0) ++scheduledWithoutSchedule;
      if (++schedExecCount[h] > 1) ++replayedHash;
      ++ok_scheduledRuns;
      ran = true;
      // The nonce was consumed when the schedule was accepted: running it must
      // not move the nonce except through the call it carries.
      _applyCall(p.call);
    } catch {}
  }

  function _trackHash(bytes32 h) internal {
    if (_hashSeen[h]) return;
    _hashSeen[h] = true;
    _hashes.push(h);
  }

  // ---------------------------------------------------------------------------
  // Ghost model
  // ---------------------------------------------------------------------------

  function _applyCall(Call memory c) internal {
    ++kindOk[c.kind];
    if (c.kind == Kind.AddOwner) {
      _model.push(c.a);
    } else if (c.kind == Kind.RemoveOwner) {
      _modelRemove(c.a);
    } else if (c.kind == Kind.ReplaceOwner) {
      _modelReplace(c.a, c.b);
    } else if (c.kind == Kind.ChangeThreshold) {
      modelThreshold = c.n;
    } else if (c.kind == Kind.IncrementNonce) {
      ++modelNonce;
    } else if (c.kind == Kind.MarkNonceUsed) {
      markedUsed[c.n] = true;
    } else if (c.kind == Kind.SetTimelock) {
      modelDelay = c.n;
    }
  }

  function _modelRemove(address a) internal {
    uint256 len = _model.length;
    for (uint256 i; i < len; ++i) {
      if (_model[i] == a) {
        _model[i] = _model[len - 1];
        _model.pop();
        return;
      }
    }
  }

  function _modelReplace(address oldOwner, address newOwner) internal {
    uint256 len = _model.length;
    for (uint256 i; i < len; ++i) {
      if (_model[i] == oldOwner) {
        _model[i] = newOwner;
        return;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Payload construction
  // ---------------------------------------------------------------------------

  function _buildAdminCall(
    uint256 kindSeed,
    uint256 aSeed,
    uint256 bSeed,
    uint256 n
  ) internal view returns (Call memory c) {
    uint256 kinds = extended ? 8 : 5;
    uint256 k = 1 + (kindSeed % kinds); // skips Transfer
    c.kind = Kind(k);
    if (c.kind == Kind.AddOwner) {
      c.a = _anyAddress(aSeed);
    } else if (c.kind == Kind.RemoveOwner) {
      c.a = aSeed % 5 == 0 ? _anyAddress(aSeed / 5) : _model[(aSeed / 5) % _model.length];
    } else if (c.kind == Kind.ReplaceOwner) {
      c.a = aSeed % 5 == 0 ? _anyAddress(aSeed / 5) : _model[(aSeed / 5) % _model.length];
      c.b = _anyAddress(bSeed);
    } else if (c.kind == Kind.ChangeThreshold) {
      c.n = _b(n, 0, _model.length + 1);
    } else if (c.kind == Kind.MarkNonceUsed) {
      c.n = modelNonce + _b(n, 0, 4);
    } else if (c.kind == Kind.SetTimelock) {
      c.n = n % 3 == 0 ? 0 : 1 hours;
    } else if (c.kind == Kind.SetDelegate) {
      c.a = _model[aSeed % _model.length];
      c.b = _delegates[bSeed % 2];
      // The wallet refuses an inactivity window of 7 days or less.
      c.n = _b(n, 7 days + 1 hours, 14 days);
    }
  }

  /// @dev The entry pointing at `owner` in the wallet's current owners
  ///      list, the sentinel when `owner` is first or not listed.
  function _prevOwner(address owner) internal view returns (address) {
    address[] memory list = wallet.getOwners();
    for (uint256 i = 1; i < list.length; ++i) {
      if (list[i] == owner) return list[i - 1];
    }
    return SENTINEL;
  }

  function _adminData(Call memory c) internal view returns (bytes memory) {
    if (c.kind == Kind.AddOwner) return abi.encodeCall(MyMultiSig.addOwner, (c.a));
    if (c.kind == Kind.RemoveOwner) return abi.encodeCall(MyMultiSig.removeOwner, (_prevOwner(c.a), c.a));
    if (c.kind == Kind.ReplaceOwner) return abi.encodeCall(MyMultiSig.replaceOwner, (_prevOwner(c.a), c.a, c.b));
    if (c.kind == Kind.ChangeThreshold) return abi.encodeCall(MyMultiSig.changeThreshold, (uint16(c.n)));
    if (c.kind == Kind.IncrementNonce) return abi.encodeCall(MyMultiSig.incrementNonce, ());
    if (c.kind == Kind.MarkNonceUsed) return abi.encodeCall(MyMultiSigExtended.markNonceAsUsed, (c.n));
    if (c.kind == Kind.SetTimelock) return abi.encodeCall(MyMultiSigExtended.setTimelockDelay, (c.n));
    return abi.encodeCall(MyMultiSigExtended.setOwnerSettings, (c.a, c.n, c.b));
  }

  /// @dev Candidate owners plus the two addresses the owner list must reject.
  function _anyAddress(uint256 seed) internal view returns (address) {
    uint256 i = seed % (CANDIDATES + 2);
    if (i == CANDIDATES) return address(0);
    if (i == CANDIDATES + 1) return SENTINEL;
    return _pool[i];
  }

  /// @dev Who submits the transaction: an owner, the outsider or a delegate.
  function _actor(uint256 seed) internal view returns (address) {
    uint256 i = seed % 4;
    if (i == 0) return outsider;
    if (i == 1) return _delegates[(seed / 4) % 2];
    return _model[(seed / 4) % _model.length];
  }

  // ---------------------------------------------------------------------------
  // Hashing and signing
  // ---------------------------------------------------------------------------

  function _txHash(Payload memory p) internal view returns (bytes32) {
    return _hashAt(p, p.nonce);
  }

  function _hashAt(Payload memory p, uint256 nonce_) internal view returns (bytes32) {
    bytes32 structHash = extended
      ? keccak256(
        abi.encode(TYPEHASH_OP, p.to, p.value, keccak256(p.data), GAS, nonce_, p.validUntil, uint8(0))
      )
      : keccak256(abi.encode(TYPEHASH, p.to, p.value, keccak256(p.data), GAS, nonce_, p.validUntil));
    return keccak256(abi.encodePacked('\x19\x01', domainSeparator, structHash));
  }

  /// @dev Votes over `typedDataHash`, which is the final EIP-712 digest.
  ///      mode 0: exactly `threshold` owners; 1: every owner; 2: one owner
  ///      short of the threshold; 3: threshold-1 owners plus the outsider;
  ///      4: the threshold signed twice by the same owner.
  function _sigs(bytes32 typedDataHash, uint256 mode, uint256 seed) internal view returns (bytes memory) {
    address[] memory owners = wallet.getOwners();
    uint256 th = wallet.threshold();
    uint256 n;
    if (mode == 0) n = th;
    else if (mode == 1) n = owners.length;
    else if (mode == 2) n = th - 1;
    else if (mode == 3) n = th - 1;
    else n = th;
    Vote[] memory votes = new Vote[](mode == 3 ? n + 1 : n);
    uint256 start = seed % owners.length;
    for (uint256 i; i < n; ++i) {
      address o = mode == 4 ? owners[start] : owners[(start + i) % owners.length];
      votes[i] = Vote(o, _signDigest(o, typedDataHash));
    }
    if (mode == 3) votes[n] = Vote(outsider, _signDigest(outsider, typedDataHash));
    return VoteEncoding.sortVotes(abi.encode(votes));
  }

  /// @dev The wallet digest is `keccak256(0x1901 || domain || structHash)`; the
  ///      payload hash computed above is already that digest, so sign it raw.
  function _signDigest(address signer, bytes32 digest) internal view returns (bytes memory) {
    (uint8 v, bytes32 r, bytes32 s) = vm.sign(pkOf[signer], digest);
    return abi.encodePacked(r, s, v);
  }

  function _b(uint256 x, uint256 lo, uint256 hi) internal pure returns (uint256) {
    if (hi <= lo) return lo;
    return lo + (x % (hi - lo + 1));
  }
}
