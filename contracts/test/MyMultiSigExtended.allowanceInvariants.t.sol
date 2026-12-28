// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { Test } from 'forge-std/Test.sol';
import { StdInvariant } from 'forge-std/StdInvariant.sol';
import { MyMultiSigExtended } from '../MyMultiSigExtended.sol';
import { MockERC20 } from '../mocks/MockERC20.sol';
import { AllowanceHandler } from './shared/AllowanceHandler.t.sol';

/// @title MyMultiSigExtended allowance path invariants
/// @notice `execTransactionWithSpendingAllowance` is the one entry point that a
///         single owner can use without the threshold. `AllowanceHandler` drives
///         it with owners (each with a daily limit), a non-owner and a delegate,
///         measuring real balances of the wallet, and the invariants require:
///           1. the path never moves a non-ETH asset: an ERC-20 held by the
///              wallet keeps its balance and nobody gets an approval from it
///           2. the path never spends more ETH per day than the owner's daily
///              limit, never for anyone but the signing owner, and every
///              signature completes at most once
contract MyMultiSigExtendedAllowanceInvariantsTest is Test {
  MyMultiSigExtended internal wallet;
  MockERC20 internal token;
  AllowanceHandler internal handler;

  address internal constant ENTRY_POINT_STUB = address(0xE17E17);

  function setUp() public {
    vm.warp(1_000_000);
    address[] memory owners = new address[](4);
    for (uint256 i; i < 4; ++i) owners[i] = vm.addr(0xA11CE000 + i);
    wallet = new MyMultiSigExtended('AllowanceInvariantWallet', owners, 2, true, ENTRY_POINT_STUB);
    vm.deal(address(wallet), 100 ether);

    token = new MockERC20();
    token.mint(address(wallet), 1_000 ether);

    // Three owners start with a daily limit; the fourth has none.
    vm.startPrank(address(wallet));
    wallet.setDailySpendingLimit(owners[0], 1 ether);
    wallet.setDailySpendingLimit(owners[1], 2 ether);
    wallet.setDailySpendingLimit(owners[2], 0.5 ether);
    vm.stopPrank();

    handler = new AllowanceHandler(wallet, token);
    targetContract(address(handler));
    bytes4[] memory selectors = new bytes4[](8);
    selectors[0] = AllowanceHandler.setLimit.selector;
    selectors[1] = AllowanceHandler.spend.selector;
    selectors[2] = AllowanceHandler.spendWithData.selector;
    selectors[3] = AllowanceHandler.spendToWallet.selector;
    selectors[4] = AllowanceHandler.replay.selector;
    selectors[5] = AllowanceHandler.warp.selector;
    selectors[6] = AllowanceHandler.topUp.selector;
    selectors[7] = AllowanceHandler.spendAsOwner.selector;
    targetSelector(StdInvariant.FuzzSelector({ addr: address(handler), selectors: selectors }));
  }

  // ---------------------------------------------------------------------------
  // Invariant 4a — never moves a non-ETH asset
  // ---------------------------------------------------------------------------

  /// forge-config: default.invariant.runs = 64
  /// forge-config: default.invariant.depth = 80
  function invariant_allowancePathNeverMovesTokens() public view {
    assertEq(handler.tokenMoved(), 0, 'an allowance call changed the wallet token balance');
    assertGe(token.balanceOf(address(wallet)), handler.tokenFloor(), 'wallet token balance dropped');
    assertEq(handler.tokenApproved(), 0, 'an allowance call left a token approval behind');
    assertEq(handler.dataCallAccepted(), 0, 'an allowance call carrying calldata was accepted');
    assertEq(handler.selfOrModuleCall(), 0, 'an allowance call to the wallet itself was accepted');
  }

  // ---------------------------------------------------------------------------
  // Invariant 4b — daily ETH limit
  // ---------------------------------------------------------------------------

  /// forge-config: default.invariant.runs = 64
  /// forge-config: default.invariant.depth = 80
  function invariant_allowancePathRespectsDailyLimit() public view {
    assertEq(handler.unauthorizedSpend(), 0, 'ETH spent for a caller that is not the signing owner');
    assertEq(handler.spentWithoutLimit(), 0, 'ETH spent by an owner without a daily limit');
    assertEq(handler.overDailyLimit(), 0, 'an owner spent more than the daily limit in a window');
    assertEq(handler.signatureReplayed(), 0, 'an allowance signature completed twice');

    // The allowance nonce moves once per completed call and never touches the
    // threshold nonce, which only moves with signed admin transactions.
    assertEq(uint256(wallet.allowanceNonce()), handler.completedCalls(), 'allowanceNonce != completed calls');
    assertEq(uint256(wallet.nonce()), handler.adminExecs(), 'allowance path moved the main nonce');

    address[] memory owners = handler.owners();
    for (uint256 i; i < owners.length; ++i) {
      assertLe(
        wallet.spendingLimitRemaining(owners[i]),
        wallet.dailySpendingLimit(owners[i]),
        'remaining allowance above the limit'
      );
    }
  }

  // ---------------------------------------------------------------------------
  // A limit lowered below the amount already spent in the window
  // ---------------------------------------------------------------------------

  function test_zeroValueSpendAfterLimitLoweredBelowSpentIsNotOverspend() public {
    address owner = handler.owners()[0];
    uint256 firstLimit = 3_807693805700583492;
    uint256 firstSpend = 1_918983132566735660;
    uint256 loweredLimit = 10000001287068439;

    _handlerSetLimit(firstLimit);
    _handlerSpend(firstSpend);
    _handlerSetLimit(loweredLimit);
    _handlerSpend(0);

    assertEq(wallet.dailySpendingLimit(owner), loweredLimit, 'limit not lowered');
    assertEq(handler.completedCalls(), 2, 'both spends complete');
    assertEq(handler.ethSpends(), 1, 'only the first spend moves ETH');
    assertEq(address(wallet).balance, 100 ether - firstSpend, 'unexpected wallet balance');
    assertEq(handler.windowSpent(owner), firstSpend, 'unexpected window total');
    assertEq(wallet.spendingLimitRemaining(owner), 0, 'remaining saturates at zero');
    assertEq(handler.overDailyLimit(), 0, 'a zero-value call is not an overspend');
    invariant_allowancePathRespectsDailyLimit();
  }

  function testFuzz_anySpendAfterLimitLoweredBelowSpentReverts(uint256 value) public {
    address owner = handler.owners()[0];
    _handlerSetLimit(2 ether);
    _handlerSpend(1 ether);
    _handlerSetLimit(0.5 ether);
    assertEq(handler.ethSpends(), 1, 'the first spend moves ETH');

    _expectLimitExceeded(owner, 1);
    _expectLimitExceeded(owner, bound(value, 1, type(uint256).max));
    assertEq(address(wallet).balance, 99 ether, 'a reverted spend moved ETH');
  }

  /// @dev Sets the first owner's daily limit through the handler, which takes
  ///      limits in the range [0.01 ether, 5 ether].
  function _handlerSetLimit(uint256 limit) internal {
    handler.setLimit(0, (limit - 0.01 ether) * 4 + 1);
    assertEq(wallet.dailySpendingLimit(handler.owners()[0]), limit, 'handler set another limit');
  }

  /// @dev The first owner signs and submits a spend of `value` through the
  ///      handler, to a recipient that accepts ETH, with no expiry.
  function _handlerSpend(uint256 value) internal {
    handler.spend(0, 0, 2, value == 0 ? 0 : (value - 1) * 5 + 1, 0, 2);
  }

  function _expectLimitExceeded(address owner, uint256 value) internal {
    bytes32 domainSeparator = keccak256(
      abi.encode(
        keccak256('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)'),
        keccak256(bytes(wallet.name())),
        keccak256(bytes(wallet.version())),
        block.chainid,
        address(wallet)
      )
    );
    bytes32 structHash = keccak256(
      abi.encode(
        keccak256(
          'AllowanceTransaction(address to,uint256 value,bytes data,uint256 gas,uint96 nonce,uint256 validUntil)'
        ),
        address(0xE002),
        value,
        keccak256(''),
        uint256(30_000),
        wallet.allowanceNonce(),
        uint256(0)
      )
    );
    (uint8 v, bytes32 r, bytes32 s) = vm.sign(
      0xA11CE000,
      keccak256(abi.encodePacked('\x19\x01', domainSeparator, structHash))
    );

    vm.expectRevert(abi.encodeWithSelector(MyMultiSigExtended.DailySpendingLimitExceeded.selector, owner, value, 0));
    vm.prank(owner);
    wallet.execTransactionWithSpendingAllowance(address(0xE002), value, '', 30_000, 0, abi.encodePacked(r, s, v));
  }

  // ---------------------------------------------------------------------------
  // Handler sanity: the invariants are only meaningful when the handler gets
  // real spends through, so this walk fails if a path becomes dead.
  // ---------------------------------------------------------------------------

  function test_handlerWalkKeepsInvariants() public {
    for (uint256 i; i < 1_500; ++i) {
      uint256 a = i % 14;
      uint256 s1 = uint256(keccak256(abi.encode(i, 1)));
      uint256 s2 = uint256(keccak256(abi.encode(i, 2)));
      uint256 s3 = uint256(keccak256(abi.encode(i, 3)));
      uint256 s4 = uint256(keccak256(abi.encode(i, 4)));
      if (a < 4) handler.spend(s1, s1, s2, s3, s4, s2);
      else if (a < 6) handler.spend(s1, s2, s3, s4, s1, s3);
      else if (a == 6) handler.spendWithData(s1, s2, s3, s4);
      else if (a == 7) handler.spendToWallet(s1, s2);
      else if (a == 8) handler.replay(s1, s2);
      else if (a == 9) handler.setLimit(s1, s2);
      else if (a == 10) handler.warp(s1);
      else if (a == 11) handler.topUp(s1);
      else handler.spendAsOwner(s1, s2, s3, s4);
      invariant_allowancePathNeverMovesTokens();
      invariant_allowancePathRespectsDailyLimit();
    }
    assertGt(handler.ethSpends(), 0, 'no ETH spend went through');
    assertGt(handler.rejectedSpends(), 0, 'no silently failed spend was exercised');
    assertGt(handler.cumulativeAttempts(), 0, 'no spend had to count what the window already spent');
    assertGt(handler.blockedAttempts(), 0, 'no spend was blocked');
    assertGt(handler.adminExecs(), 0, 'no daily limit was changed through a signed transaction');
    assertGt(handler.completedCalls(), handler.ethSpends(), 'every completed call moved ETH');
  }
}
