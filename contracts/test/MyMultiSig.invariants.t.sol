// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { Test, console } from 'forge-std/Test.sol';
import { StdInvariant } from 'forge-std/StdInvariant.sol';
import { MyMultiSig } from '../MyMultiSig.sol';
import { MyMultiSigExtended } from '../MyMultiSigExtended.sol';
import { MultiSigHandler } from './shared/MultiSigHandler.t.sol';

/// @title MyMultiSig / MyMultiSigExtended invariants
/// @notice Handler-based invariant tests. `MultiSigHandler` drives the wallet
///         with signed transactions from bounded actors (owners, a delegate, a
///         non-owner) and keeps an independent ghost model of the owner set,
///         threshold and nonce. The invariants compare the wallet to the
///         model and require every violation counter to stay at zero:
///           1. owner list consistency (`ownerCount`, `getOwners`, `isOwner`)
///           2. `1 <= threshold <= ownerCount`
///           3. a signed transaction hash and a nonce execute at most once
///              (direct, explicit-nonce, scheduled, after `incrementNonce`)
/// @dev    The invariants live in an abstract contract so the base wallet and
///         the extended wallet run the exact same checks. Runs and depth are
///         set per test so the job stays short without touching foundry.toml.
abstract contract MultiSigInvariantsBase is Test {
  MyMultiSig internal wallet;
  MultiSigHandler internal handler;

  address internal constant ENTRY_POINT_STUB = address(0xE17E17);

  function _deployWallet(address[] memory owners, uint16 threshold) internal virtual returns (MyMultiSig);

  function _extended() internal pure virtual returns (bool);

  function setUp() public {
    vm.warp(1_000_000);
    address[] memory owners = new address[](4);
    for (uint256 i; i < 4; ++i) owners[i] = vm.addr(0xA11CE000 + i);
    wallet = _deployWallet(owners, 2);
    vm.deal(address(wallet), 1_000 ether);
    handler = new MultiSigHandler(wallet, _extended());

    targetContract(address(handler));
    bytes4[] memory selectors = new bytes4[](8);
    selectors[0] = MultiSigHandler.transfer.selector;
    selectors[1] = MultiSigHandler.admin.selector;
    selectors[2] = MultiSigHandler.replay.selector;
    selectors[3] = MultiSigHandler.runScheduled.selector;
    selectors[4] = MultiSigHandler.approve.selector;
    selectors[5] = MultiSigHandler.takeOver.selector;
    selectors[6] = MultiSigHandler.adminDirect.selector;
    selectors[7] = MultiSigHandler.warp.selector;
    targetSelector(StdInvariant.FuzzSelector({ addr: address(handler), selectors: selectors }));
  }

  // ---------------------------------------------------------------------------
  // Invariant 1 — owners list consistency
  // ---------------------------------------------------------------------------

  function _checkOwnersListIsConsistent() internal view {
    address[] memory list = wallet.getOwners();
    assertEq(wallet.ownerCount(), list.length, 'ownerCount != getOwners().length');

    for (uint256 i; i < list.length; ++i) {
      assertTrue(list[i] != address(0), 'zero address in owners list');
      assertTrue(list[i] != address(1), 'sentinel in owners list');
      assertTrue(wallet.isOwner(list[i]), 'listed owner is not isOwner');
      for (uint256 j; j < i; ++j) assertTrue(list[i] != list[j], 'duplicate owner');
    }
    assertFalse(wallet.isOwner(address(0)), 'zero address isOwner');
    assertFalse(wallet.isOwner(address(1)), 'sentinel isOwner');

    // isOwner must not answer true for anybody missing from the list.
    address[] memory pool = handler.pool();
    for (uint256 i; i < pool.length; ++i) {
      bool listed;
      for (uint256 j; j < list.length; ++j) {
        if (list[j] == pool[i]) listed = true;
      }
      assertEq(wallet.isOwner(pool[i]), listed, 'isOwner disagrees with getOwners');
    }

    // The wallet matches the ghost model after every add / remove / replace /
    // takeOverOwnership the handler got through.
    address[] memory expected = handler.modelOwners();
    assertEq(expected.length, list.length, 'owner count differs from the model');
    for (uint256 i; i < expected.length; ++i) assertTrue(wallet.isOwner(expected[i]), 'model owner missing');

    assertEq(handler.unauthorizedAdmin(), 0, 'an onlyThis admin call succeeded without a signed transaction');
  }

  // ---------------------------------------------------------------------------
  // Invariant 2 — threshold bounds
  // ---------------------------------------------------------------------------

  function _checkThresholdWithinBounds() internal view {
    uint256 threshold = wallet.threshold();
    assertGe(threshold, 1, 'threshold below 1');
    assertLe(threshold, wallet.ownerCount(), 'threshold above ownerCount');
    assertEq(threshold, handler.modelThreshold(), 'threshold differs from the model');
    assertEq(handler.quorumBypass(), 0, 'a transaction executed without reaching the threshold');
  }

  // ---------------------------------------------------------------------------
  // Invariant 3 — single execution
  // ---------------------------------------------------------------------------

  function _checkTransactionExecutesAtMostOnce() internal view {
    assertEq(handler.replayedHash(), 0, 'a transaction hash executed twice');
    assertEq(handler.reusedNonce(), 0, 'a nonce was consumed twice');
    assertEq(handler.staleNonceExecuted(), 0, 'a nonce below nonce() executed');
    assertEq(handler.executedAfterMarked(), 0, 'a nonce executed after markNonceAsUsed');
    assertEq(handler.executedAfterExpiry(), 0, 'a transaction executed after validUntil');
    assertEq(handler.scheduledWithoutSchedule(), 0, 'executeScheduled ran an unscheduled hash');

    for (uint256 i; i < handler.hashesLength(); ++i) {
      bytes32 h = handler.hashAt(i);
      assertLe(handler.execCount(h) + handler.schedCount(h), 1, 'hash executed and scheduled / twice');
      assertLe(handler.schedExecCount(h), handler.schedCount(h), 'scheduled hash ran more than scheduled');
    }
    for (uint256 i; i < handler.noncesLength(); ++i) {
      uint256 n = handler.nonceAt(i);
      assertLe(handler.nonceUse(n), 1, 'nonce consumed more than once');
      assertLt(n, wallet.nonce(), 'consumed nonce is not below nonce()');
    }
    // The nonce only moves through executions, schedules and incrementNonce.
    assertEq(uint256(wallet.nonce()), handler.modelNonce(), 'nonce differs from the model');
  }

  // ---------------------------------------------------------------------------
  // Handler sanity: the invariants above are only meaningful when the handler
  // actually gets calls through, so this walk fails if a path becomes dead.
  // ---------------------------------------------------------------------------

  function _step(uint256 r) internal {
    uint256 a = r % 16;
    uint256 s1 = uint256(keccak256(abi.encode(r, 1)));
    uint256 s2 = uint256(keccak256(abi.encode(r, 2)));
    uint256 s3 = uint256(keccak256(abi.encode(r, 3)));
    uint256 s4 = uint256(keccak256(abi.encode(r, 4)));
    // The signing mode is mostly "exactly the threshold" or "every owner".
    uint256 mode = s4 % 3 == 0 ? 1 : (s4 % 7 == 0 ? s4 : 0);
    if (a < 4) handler.transfer(s1, s2, s3, mode, s4, s1 / 7);
    else if (a < 8) handler.admin(s1, s2, s3, s4, s2, mode, s3);
    else if (a < 10) handler.replay(s1, s2, s3, s4);
    else if (a == 10) handler.runScheduled(s1, s2);
    else if (a == 11) handler.approve(s1, s2);
    else if (a == 12) handler.takeOver(s1, s2, true);
    else if (a == 13) handler.adminDirect(s1, s2, s3, s4, s1);
    else handler.warp(s1);
  }

  function test_handlerWalkKeepsInvariants() public {
    // Every step is a fresh allocation in this frame and the EVM memory cap is
    // 128 MiB, so the walk stays short and checks the invariants every 25 steps.
    for (uint256 i; i < 500; ++i) {
      _step(i);
      if (i % 25 == 24) {
        _checkOwnersListIsConsistent();
        _checkThresholdWithinBounds();
        _checkTransactionExecutesAtMostOnce();
      }
    }
    console.log('transfer', handler.kindOk(MultiSigHandler.Kind.Transfer));
    console.log('add / remove / replace', handler.kindOk(MultiSigHandler.Kind.AddOwner), handler.kindOk(MultiSigHandler.Kind.RemoveOwner), handler.kindOk(MultiSigHandler.Kind.ReplaceOwner));
    console.log('threshold / incrementNonce', handler.kindOk(MultiSigHandler.Kind.ChangeThreshold), handler.kindOk(MultiSigHandler.Kind.IncrementNonce));
    console.log('markUsed / timelock / delegate', handler.kindOk(MultiSigHandler.Kind.MarkNonceUsed), handler.kindOk(MultiSigHandler.Kind.SetTimelock), handler.kindOk(MultiSigHandler.Kind.SetDelegate));
    console.log('scheduled / ran / takeovers', handler.ok_schedules(), handler.ok_scheduledRuns(), handler.ok_takeovers());
    console.log('approvals / surplus', handler.ok_approvals(), handler.ok_surplus());
    assertGt(handler.kindOk(MultiSigHandler.Kind.Transfer), 0, 'no transfer executed');
    assertGt(handler.kindOk(MultiSigHandler.Kind.AddOwner), 0, 'no addOwner executed');
    assertGt(handler.kindOk(MultiSigHandler.Kind.RemoveOwner), 0, 'no removeOwner executed');
    assertGt(handler.kindOk(MultiSigHandler.Kind.ReplaceOwner), 0, 'no replaceOwner executed');
    assertGt(handler.kindOk(MultiSigHandler.Kind.ChangeThreshold), 0, 'no changeThreshold executed');
    assertGt(handler.kindOk(MultiSigHandler.Kind.IncrementNonce), 0, 'no incrementNonce executed');
    assertGt(handler.ok_surplus(), 0, 'no surplus-signature transaction executed');
    _assertExtendedPathsReached();
  }

  function _assertExtendedPathsReached() internal view virtual {}
}

/// @notice Base wallet: `execTransaction` (5 and 6 argument overloads).
contract MyMultiSigInvariantsTest is MultiSigInvariantsBase {
  function _deployWallet(address[] memory owners, uint16 threshold) internal override returns (MyMultiSig) {
    return new MyMultiSig('InvariantWallet', owners, threshold);
  }

  function _extended() internal pure override returns (bool) {
    return false;
  }

  // Invariant entry points: declared in the concrete contract (not in the
  // shared base) so the per-test `forge-config` runs / depth apply.

  /// forge-config: default.invariant.runs = 64
  /// forge-config: default.invariant.depth = 80
  function invariant_ownersListIsConsistent() public view {
    _checkOwnersListIsConsistent();
  }

  /// forge-config: default.invariant.runs = 64
  /// forge-config: default.invariant.depth = 80
  function invariant_thresholdWithinBounds() public view {
    _checkThresholdWithinBounds();
  }

  /// forge-config: default.invariant.runs = 64
  /// forge-config: default.invariant.depth = 80
  function invariant_transactionExecutesAtMostOnce() public view {
    _checkTransactionExecutesAtMostOnce();
  }
}

/// @notice Extended wallet: explicit-nonce `execTransaction`, timelock
///         `scheduleTransaction` / `executeScheduled`, `markNonceAsUsed`,
///         delegates and `takeOverOwnership`.
contract MyMultiSigExtendedInvariantsTest is MultiSigInvariantsBase {
  function _deployWallet(address[] memory owners, uint16 threshold) internal override returns (MyMultiSig) {
    return new MyMultiSigExtended('InvariantWalletExt', owners, threshold, true, ENTRY_POINT_STUB);
  }

  function _extended() internal pure override returns (bool) {
    return true;
  }

  // Invariant entry points: declared in the concrete contract (not in the
  // shared base) so the per-test `forge-config` runs / depth apply.

  /// forge-config: default.invariant.runs = 64
  /// forge-config: default.invariant.depth = 80
  function invariant_ownersListIsConsistent() public view {
    _checkOwnersListIsConsistent();
  }

  /// forge-config: default.invariant.runs = 64
  /// forge-config: default.invariant.depth = 80
  function invariant_thresholdWithinBounds() public view {
    _checkThresholdWithinBounds();
  }

  /// forge-config: default.invariant.runs = 64
  /// forge-config: default.invariant.depth = 80
  function invariant_transactionExecutesAtMostOnce() public view {
    _checkTransactionExecutesAtMostOnce();
  }

  function _assertExtendedPathsReached() internal view override {
    assertGt(handler.kindOk(MultiSigHandler.Kind.MarkNonceUsed), 0, 'no markNonceAsUsed executed');
    assertGt(handler.kindOk(MultiSigHandler.Kind.SetTimelock), 0, 'no setTimelockDelay executed');
    assertGt(handler.ok_schedules(), 0, 'no transaction scheduled');
    assertGt(handler.ok_scheduledRuns(), 0, 'no scheduled transaction executed');
    assertGt(handler.ok_takeovers(), 0, 'no takeOverOwnership succeeded');
  }
}
