// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { VoteEncoding } from './shared/VoteEncoding.t.sol';
import { Helper } from './shared/helper.t.sol';
import { MyMultiSigExtended } from '../MyMultiSigExtended.sol';
import { MockGuard } from '../mocks/MockGuard.sol';
import { PackedUserOperation } from '../interfaces/PackedUserOperation.sol';
import './shared/mocks/MockEntryPoint.t.sol';

/// @title Strict guard mode
/// @notice `setStrictGuard` makes a reverting `checkAfterExecution` revert
///         the whole transaction on every path that runs the post-check;
///         `setGuard` keeps the default mode, where the failure is only
///         logged. A guard that reverts on every call can always be removed
///         with `setGuard(address(0))`, which also leaves strict mode.
contract MyMultiSigExtendedStrictGuardTest is Helper {
  MyMultiSigExtended internal wallet;
  MockEntryPoint internal mockEntryPoint;
  MockGuard internal guard;

  address internal constant RECIPIENT = address(0xa11ce);
  uint256 internal constant TXN_GAS = 200_000;

  uint8 internal constant GUARD_PASS = 0;
  uint8 internal constant GUARD_POST_REVERTS = 3;
  uint8 internal constant GUARD_ALWAYS_REVERTS = 4;

  event GuardSet(address indexed guard);
  event GuardStrictModeSet(bool strict);
  event PostExecutionGuardFailed(address indexed guard, bytes reason);

  function setUp() public {
    (myMultiSigFactory, myMultiSig) = initialize_tests(LOG_LEVEL, TestType.TestWithFactory);

    address[] memory owners = new address[](2);
    owners[0] = OWNERS[0];
    owners[1] = OWNERS[1];

    mockEntryPoint = new MockEntryPoint();
    wallet = new MyMultiSigExtended('StrictGuardWallet', owners, 2, ONLY_OWNERS_REQUEST, address(mockEntryPoint));
    guard = new MockGuard();
    vm.deal(address(wallet), 10 ether);
  }

  // ---------- helpers ----------

  function _setStrictGuard() internal {
    vm.prank(address(wallet));
    wallet.setStrictGuard(address(guard));
  }

  function _setDefaultGuard() internal {
    vm.prank(address(wallet));
    wallet.setGuard(address(guard));
  }

  function _postRevertReason() internal pure returns (bytes memory) {
    return abi.encodeWithSignature('Error(string)', 'MockGuard: post-exec failure');
  }

  function _guardReverted() internal view returns (bytes memory) {
    return abi.encodeWithSelector(MyMultiSigExtended.GuardReverted.selector, address(guard), _postRevertReason());
  }

  /// @dev Both owners sign the 7-field payload at `nonce_`.
  function _sign(
    address to,
    uint256 value,
    bytes memory data,
    uint256 nonce_,
    uint8 operation
  ) internal returns (bytes memory) {
    bytes32 domainSeparator = build_domainSeparator(wallet, wallet.name());
    bytes32 structHash = keccak256(
      abi.encode(
        keccak256(
          'Transaction(address to,uint256 value,bytes data,uint256 gas,uint96 nonce,uint256 validUntil,uint8 operation)'
        ),
        to,
        value,
        keccak256(data),
        TXN_GAS,
        nonce_,
        uint256(0),
        operation
      )
    );
    Vote[] memory votes = new Vote[](2);
    votes[0] = Vote({ owner: OWNERS[0], sig: signature_signHashed(OWNERS_PK[0], domainSeparator, structHash) });
    votes[1] = Vote({ owner: OWNERS[1], sig: signature_signHashed(OWNERS_PK[1], domainSeparator, structHash) });
    return VoteEncoding.sortVotes(abi.encode(votes));
  }

  /// @dev Signs and runs a threshold `execTransaction` at the current nonce.
  function _exec(address to, uint256 value, bytes memory data) internal returns (bool) {
    uint256 nonce_ = wallet.nonce();
    bytes memory signatures = _sign(to, value, data, nonce_, 0);
    vm.prank(OWNERS[0]);
    return wallet.execTransaction(to, value, data, TXN_GAS, nonce_, 0, 0, signatures);
  }

  function _expectExecReverts(address to, uint256 value, bytes memory data, bytes memory reason) internal {
    uint256 nonce_ = wallet.nonce();
    bytes memory signatures = _sign(to, value, data, nonce_, 0);
    vm.prank(OWNERS[0]);
    vm.expectRevert(reason);
    wallet.execTransaction(to, value, data, TXN_GAS, nonce_, 0, 0, signatures);
  }

  function _batchData() internal pure returns (bytes memory) {
    address[] memory to = new address[](2);
    to[0] = RECIPIENT;
    to[1] = address(0xb0b);
    uint256[] memory value = new uint256[](2);
    value[0] = 1 ether;
    value[1] = 1 ether;
    bytes[] memory data = new bytes[](2);
    uint256[] memory gas_ = new uint256[](2);
    gas_[0] = 30_000;
    gas_[1] = 30_000;
    return abi.encodeWithSignature('multiRequestStrict(address[],uint256[],bytes[],uint256[])', to, value, data, gas_);
  }

  function _userOp(address to, uint256 value, bytes memory data) internal view returns (PackedUserOperation memory op) {
    op = PackedUserOperation({
      sender: address(wallet),
      nonce: mockEntryPoint.getNonce(address(wallet), 0),
      initCode: '',
      callData: abi.encodeWithSignature('execute(address,uint256,bytes)', to, value, data),
      accountGasLimits: bytes32(0),
      preVerificationGas: 0,
      gasFees: bytes32(0),
      paymasterAndData: '',
      signature: ''
    });
    bytes32 digest = wallet.userOpSigningHash(mockEntryPoint.getUserOpHash(op));
    Vote[] memory votes = new Vote[](2);
    for (uint256 i; i < 2; ++i) {
      (uint8 v, bytes32 r, bytes32 s) = vm.sign(OWNERS_PK[i], digest);
      votes[i] = Vote({ owner: OWNERS[i], sig: abi.encodePacked(r, s, v) });
    }
    op.signature = VoteEncoding.sortVotes(abi.encode(votes));
  }

  function _handleOp(PackedUserOperation memory op) internal {
    PackedUserOperation[] memory ops = new PackedUserOperation[](1);
    ops[0] = op;
    mockEntryPoint.handleOps(ops, payable(address(0xbeef)));
  }

  /// @dev Schedules a native transfer that the value cap makes sensitive.
  function _scheduleSensitiveTransfer() internal returns (uint256 nonce_) {
    vm.startPrank(address(wallet));
    wallet.setTimelockDelay(60);
    wallet.setSensitiveValueThreshold(1 ether);
    vm.stopPrank();
    nonce_ = wallet.nonce();
    bytes memory signatures = _sign(RECIPIENT, 1 ether, '', nonce_, 0);
    vm.prank(OWNERS[0]);
    wallet.scheduleTransaction(RECIPIENT, 1 ether, '', TXN_GAS, nonce_, 0, signatures);
    vm.warp(block.timestamp + 61);
  }

  function _allowanceSignature(uint256 value) internal returns (bytes memory) {
    bytes32 structHash = keccak256(
      abi.encode(
        keccak256('AllowanceTransaction(address to,uint256 value,bytes data,uint256 gas,uint96 nonce,uint256 validUntil)'),
        RECIPIENT,
        value,
        keccak256(''),
        TXN_GAS,
        uint256(wallet.allowanceNonce()),
        uint256(0)
      )
    );
    return signature_signHashed(OWNERS_PK[0], build_domainSeparator(wallet, wallet.name()), structHash);
  }

  // ---------- configuration ----------

  function test_strictGuard_isOffByDefault() public {
    assertFalse(wallet.strictGuard());
    _setDefaultGuard();
    assertFalse(wallet.strictGuard());
  }

  function test_setStrictGuard_setsGuardAndStrictMode() public {
    vm.expectEmit(true, false, false, true, address(wallet));
    emit GuardSet(address(guard));
    vm.expectEmit(false, false, false, true, address(wallet));
    emit GuardStrictModeSet(true);
    _setStrictGuard();
    assertEq(wallet.guard(), address(guard));
    assertTrue(wallet.strictGuard());
  }

  function test_setGuard_leavesStrictMode() public {
    _setStrictGuard();
    vm.expectEmit(true, false, false, true, address(wallet));
    emit GuardSet(address(guard));
    vm.expectEmit(false, false, false, true, address(wallet));
    emit GuardStrictModeSet(false);
    _setDefaultGuard();
    assertEq(wallet.guard(), address(guard));
    assertFalse(wallet.strictGuard());
  }

  function test_setStrictGuard_rejectsZeroAddress() public {
    vm.prank(address(wallet));
    vm.expectRevert(MyMultiSigExtended.GuardIsZeroAddress.selector);
    wallet.setStrictGuard(address(0));
  }

  function test_setStrictGuard_onlyThis() public {
    vm.prank(OWNERS[0]);
    vm.expectRevert();
    wallet.setStrictGuard(address(guard));
  }

  function test_setStrictGuard_isSensitiveByDefault() public view {
    assertTrue(wallet.isSensitiveSelector(wallet.setStrictGuard.selector));
  }

  function test_setStrictGuard_throughThreshold() public {
    assertTrue(_exec(address(wallet), 0, abi.encodeCall(wallet.setStrictGuard, (address(guard)))));
    assertEq(wallet.guard(), address(guard));
    assertTrue(wallet.strictGuard());
  }

  // ---------- strict mode: a passing guard does not block anything ----------

  function test_strict_passingGuard_execSucceeds() public {
    _setStrictGuard();
    assertTrue(_exec(RECIPIENT, 1 ether, ''));
    assertEq(RECIPIENT.balance, 1 ether);
    assertEq(guard.checkAfterExecutionCalls(), 1);
  }

  // ---------- strict mode: a failing post-check reverts every path ----------

  function test_strict_exec_revertsOnPostCheckFailure() public {
    _setStrictGuard();
    guard.setMode(GUARD_POST_REVERTS);
    uint256 nonceBefore = wallet.nonce();
    _expectExecReverts(RECIPIENT, 1 ether, '', _guardReverted());
    assertEq(RECIPIENT.balance, 0);
    assertEq(wallet.nonce(), nonceBefore);
  }

  function test_strict_batch_revertsOnPostCheckFailure() public {
    _setStrictGuard();
    guard.setMode(GUARD_POST_REVERTS);
    _expectExecReverts(address(wallet), 0, _batchData(), _guardReverted());
    assertEq(RECIPIENT.balance, 0);
    assertEq(address(0xb0b).balance, 0);
  }

  function test_strict_executeScheduled_revertsOnPostCheckFailure() public {
    uint256 nonce_ = _scheduleSensitiveTransfer();
    _setStrictGuard();
    guard.setMode(GUARD_POST_REVERTS);

    vm.expectRevert(_guardReverted());
    wallet.executeScheduled(RECIPIENT, 1 ether, '', TXN_GAS, nonce_, 0);
    assertEq(RECIPIENT.balance, 0);

    // The schedule is still pending: it runs once the guard passes again.
    guard.setMode(GUARD_PASS);
    wallet.executeScheduled(RECIPIENT, 1 ether, '', TXN_GAS, nonce_, 0);
    assertEq(RECIPIENT.balance, 1 ether);
  }

  function test_strict_module_revertsOnPostCheckFailure() public {
    address module = address(0x0d0d);
    vm.prank(address(wallet));
    wallet.enableModule(module);
    _setStrictGuard();
    guard.setMode(GUARD_POST_REVERTS);

    vm.prank(module);
    vm.expectRevert(_guardReverted());
    wallet.execTransactionFromModule(RECIPIENT, 1 ether, '', 0);
    assertEq(RECIPIENT.balance, 0);
  }

  function test_strict_userOpExecute_revertsOnPostCheckFailure() public {
    _setStrictGuard();
    guard.setMode(GUARD_POST_REVERTS);
    PackedUserOperation memory op = _userOp(RECIPIENT, 1 ether, '');

    vm.expectRevert(_guardReverted());
    _handleOp(op);
    assertEq(RECIPIENT.balance, 0);
  }

  function test_strict_allowance_revertsOnPostCheckFailure() public {
    vm.prank(address(wallet));
    wallet.setDailySpendingLimit(OWNERS[0], 5 ether);
    _setStrictGuard();
    guard.setMode(GUARD_POST_REVERTS);
    bytes memory signature = _allowanceSignature(1 ether);

    vm.prank(OWNERS[0]);
    vm.expectRevert(_guardReverted());
    wallet.execTransactionWithSpendingAllowance(RECIPIENT, 1 ether, '', TXN_GAS, 0, signature);
    assertEq(RECIPIENT.balance, 0);
    assertEq(wallet.allowanceNonce(), 0);
  }

  // ---------- default mode: a failing post-check is only logged ----------

  function test_default_exec_logsPostCheckFailure() public {
    _setDefaultGuard();
    guard.setMode(GUARD_POST_REVERTS);
    vm.expectEmit(true, false, false, true, address(wallet));
    emit PostExecutionGuardFailed(address(guard), _postRevertReason());
    assertTrue(_exec(RECIPIENT, 1 ether, ''));
    assertEq(RECIPIENT.balance, 1 ether);
  }

  function test_default_batch_logsPostCheckFailure() public {
    _setDefaultGuard();
    guard.setMode(GUARD_POST_REVERTS);
    vm.expectEmit(true, false, false, true, address(wallet));
    emit PostExecutionGuardFailed(address(guard), _postRevertReason());
    assertTrue(_exec(address(wallet), 0, _batchData()));
    assertEq(RECIPIENT.balance, 1 ether);
  }

  function test_default_executeScheduled_logsPostCheckFailure() public {
    uint256 nonce_ = _scheduleSensitiveTransfer();
    _setDefaultGuard();
    guard.setMode(GUARD_POST_REVERTS);
    vm.expectEmit(true, false, false, true, address(wallet));
    emit PostExecutionGuardFailed(address(guard), _postRevertReason());
    wallet.executeScheduled(RECIPIENT, 1 ether, '', TXN_GAS, nonce_, 0);
    assertEq(RECIPIENT.balance, 1 ether);
  }

  function test_default_module_logsPostCheckFailure() public {
    address module = address(0x0d0d);
    vm.prank(address(wallet));
    wallet.enableModule(module);
    _setDefaultGuard();
    guard.setMode(GUARD_POST_REVERTS);

    vm.expectEmit(true, false, false, true, address(wallet));
    emit PostExecutionGuardFailed(address(guard), _postRevertReason());
    vm.prank(module);
    assertTrue(wallet.execTransactionFromModule(RECIPIENT, 1 ether, '', 0));
    assertEq(RECIPIENT.balance, 1 ether);
  }

  function test_default_userOpExecute_logsPostCheckFailure() public {
    _setDefaultGuard();
    guard.setMode(GUARD_POST_REVERTS);
    PackedUserOperation memory op = _userOp(RECIPIENT, 1 ether, '');
    vm.expectEmit(true, false, false, true, address(wallet));
    emit PostExecutionGuardFailed(address(guard), _postRevertReason());
    _handleOp(op);
    assertEq(RECIPIENT.balance, 1 ether);
  }

  function test_default_allowance_logsPostCheckFailure() public {
    vm.prank(address(wallet));
    wallet.setDailySpendingLimit(OWNERS[0], 5 ether);
    _setDefaultGuard();
    guard.setMode(GUARD_POST_REVERTS);
    bytes memory signature = _allowanceSignature(1 ether);

    vm.expectEmit(true, false, false, true, address(wallet));
    emit PostExecutionGuardFailed(address(guard), _postRevertReason());
    vm.prank(OWNERS[0]);
    assertTrue(wallet.execTransactionWithSpendingAllowance(RECIPIENT, 1 ether, '', TXN_GAS, 0, signature));
    assertEq(RECIPIENT.balance, 1 ether);
  }

  // ---------- allowance: cap lowered below the amount already spent ----------

  /// @dev Owner 0 spends `spent` under a 5 ether cap, then the wallet lowers
  ///      the cap to `newCap`, all inside the same 24h period.
  function _spendThenLowerCap(uint256 spent, uint256 newCap) internal {
    vm.startPrank(address(wallet));
    wallet.setDailySpendingLimit(OWNERS[0], 5 ether);
    vm.stopPrank();
    bytes memory signature = _allowanceSignature(spent);
    vm.prank(OWNERS[0]);
    assertTrue(wallet.execTransactionWithSpendingAllowance(RECIPIENT, spent, '', TXN_GAS, 0, signature));
    vm.prank(address(wallet));
    wallet.setDailySpendingLimit(OWNERS[0], newCap);
  }

  function _expectAllowanceExceeded(uint256 value) internal {
    bytes memory signature = _allowanceSignature(value);
    vm.expectRevert(abi.encodeWithSelector(MyMultiSigExtended.DailySpendingLimitExceeded.selector, OWNERS[0], value, 0));
    vm.prank(OWNERS[0]);
    wallet.execTransactionWithSpendingAllowance(RECIPIENT, value, '', TXN_GAS, 0, signature);
  }

  function test_allowance_capLoweredBelowSpent_revertsWithLimitExceeded() public {
    _spendThenLowerCap(3 ether, 1 ether);
    assertEq(wallet.spendingLimitRemaining(OWNERS[0]), 0);
    _expectAllowanceExceeded(1);
    assertEq(RECIPIENT.balance, 3 ether);
  }

  function test_allowance_capLoweredToExactlySpent_revertsWithLimitExceeded() public {
    _spendThenLowerCap(3 ether, 3 ether);
    assertEq(wallet.spendingLimitRemaining(OWNERS[0]), 0);
    _expectAllowanceExceeded(1);
    assertEq(RECIPIENT.balance, 3 ether);
  }

  function test_allowance_capLoweredBelowSpent_fullyAvailableAfterRollover() public {
    _spendThenLowerCap(3 ether, 1 ether);
    vm.warp(block.timestamp + 1 days);
    assertEq(wallet.spendingLimitRemaining(OWNERS[0]), 1 ether);
    bytes memory signature = _allowanceSignature(1 ether);
    vm.prank(OWNERS[0]);
    assertTrue(wallet.execTransactionWithSpendingAllowance(RECIPIENT, 1 ether, '', TXN_GAS, 0, signature));
    assertEq(RECIPIENT.balance, 4 ether);
    assertEq(wallet.spendingLimitRemaining(OWNERS[0]), 0);
  }

  function test_allowance_capLoweredBelowSpent_zeroValueSpendStillPasses() public {
    _spendThenLowerCap(3 ether, 1 ether);
    bytes memory signature = _allowanceSignature(0);
    vm.prank(OWNERS[0]);
    assertTrue(wallet.execTransactionWithSpendingAllowance(RECIPIENT, 0, '', TXN_GAS, 0, signature));
    assertEq(RECIPIENT.balance, 3 ether);
  }

  // ---------- strict mode never locks the wallet ----------

  function test_strict_alwaysRevertingGuard_blocksOtherCalls() public {
    _setStrictGuard();
    guard.setMode(GUARD_ALWAYS_REVERTS);
    bytes memory reason = abi.encodeWithSelector(
      MyMultiSigExtended.GuardReverted.selector,
      address(guard),
      abi.encodeWithSignature('Error(string)', 'MockGuard: explicit reject')
    );
    _expectExecReverts(RECIPIENT, 1 ether, '', reason);
    // Leaving strict mode through `setStrictGuard` still needs the guard.
    _expectExecReverts(address(wallet), 0, abi.encodeCall(wallet.setStrictGuard, (address(0xdead))), reason);
  }

  function test_strict_alwaysRevertingGuard_canBeRemoved() public {
    _setStrictGuard();
    guard.setMode(GUARD_ALWAYS_REVERTS);

    vm.expectEmit(true, false, false, true, address(wallet));
    emit GuardSet(address(0));
    vm.expectEmit(false, false, false, true, address(wallet));
    emit GuardStrictModeSet(false);
    assertTrue(_exec(address(wallet), 0, abi.encodeCall(wallet.setGuard, (address(0)))));

    assertEq(wallet.guard(), address(0));
    assertFalse(wallet.strictGuard());
    // The wallet is usable again.
    assertTrue(_exec(RECIPIENT, 1 ether, ''));
    assertEq(RECIPIENT.balance, 1 ether);
  }

  function test_strict_alwaysRevertingGuard_canBeReplacedInDefaultMode() public {
    _setStrictGuard();
    guard.setMode(GUARD_ALWAYS_REVERTS);
    MockGuard replacement = new MockGuard();
    replacement.setMode(GUARD_POST_REVERTS);

    // The replacement's post-check fails on the `setGuard` call itself, but
    // strict mode is already off, so the failure is only logged.
    vm.expectEmit(true, false, false, true, address(wallet));
    emit PostExecutionGuardFailed(address(replacement), _postRevertReason());
    assertTrue(_exec(address(wallet), 0, abi.encodeCall(wallet.setGuard, (address(replacement)))));
    assertEq(wallet.guard(), address(replacement));
    assertFalse(wallet.strictGuard());
  }

  function test_strict_alwaysRevertingGuard_canBeRemovedThroughTimelock() public {
    vm.prank(address(wallet));
    wallet.setTimelockDelay(60);
    _setStrictGuard();
    guard.setMode(GUARD_ALWAYS_REVERTS);

    bytes memory data = abi.encodeCall(wallet.setGuard, (address(0)));
    uint256 nonce_ = wallet.nonce();
    bytes memory signatures = _sign(address(wallet), 0, data, nonce_, 0);
    vm.prank(OWNERS[0]);
    wallet.scheduleTransaction(address(wallet), 0, data, TXN_GAS, nonce_, 0, signatures);
    vm.warp(block.timestamp + 61);
    wallet.executeScheduled(address(wallet), 0, data, TXN_GAS, nonce_, 0);

    assertEq(wallet.guard(), address(0));
    assertFalse(wallet.strictGuard());
  }
}
