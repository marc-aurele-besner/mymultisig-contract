// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { Helper } from './shared/helper.t.sol';
import { MyMultiSigExtended } from '../MyMultiSigExtended.sol';
import { MockModule } from '../mocks/MockModule.sol';
import { MockReentrantModule } from '../mocks/MockReentrantModule.sol';

/// @title Module entry-point hardening tests
/// @notice Wallet-side protections of `execTransactionFromModule`: the
///         reentrancy guard, the `requireTxSuccess()` failure policy, the
///         ban on module self-calls and DELEGATECALL, and the
///         sensitive-selector registration of `setRequireTxSuccess`.
contract MyMultiSigExtendedModuleGuardTest is Helper {
  MockModule internal module;
  MockReentrantModule internal reentrantModule;

  /// @dev Gas forwarded to the inner call of wallet-driven execs — admin
  ///      setters write cold storage slots, so this needs more than the
  ///      suite-wide `DEFAULT_GAS`.
  uint256 internal constant EXEC_GAS = 300_000;

  event ModuleTransactionExecuted(
    address indexed module,
    address indexed to,
    uint256 indexed value,
    bytes data,
    uint256 operation,
    bool success
  );

  function setUp() public {
    initialize_helper(LOG_LEVEL, TestType.TestWithoutFactory_extended);
    module = new MockModule(myMultiSigExtended);
    reentrantModule = new MockReentrantModule(myMultiSigExtended);
    _execFromWallet(abi.encodeWithSignature('enableModule(address)', address(module)));
    _execFromWallet(abi.encodeWithSignature('enableModule(address)', address(reentrantModule)));
    assertTrue(myMultiSigExtended.isModule(address(module)));
    assertTrue(myMultiSigExtended.isModule(address(reentrantModule)));
  }

  function _ownersPk() internal view returns (uint256[] memory pks) {
    pks = new uint256[](2);
    pks[0] = OWNERS_PK[0];
    pks[1] = OWNERS_PK[1];
  }

  /// @dev Threshold-signed `execTransaction` from the wallet to itself.
  function _execFromWallet(bytes memory data_) internal {
    address to_ = address(myMultiSig);
    help_execTransaction(
      myMultiSig,
      OWNERS[0],
      to_,
      0,
      data_,
      EXEC_GAS,
      build_signatures(myMultiSig, _ownersPk(), to_, 0, data_, EXEC_GAS)
    );
  }

  // ---------- reentrancy ----------

  function test_module_reentrancy_is_blocked() public {
    // The nested `execTransactionFromModule` inside `reenter()` hits the
    // wallet's reentrancy guard; the guard's revert payload bubbles back
    // out through the outer module call.
    vm.expectRevert(abi.encodeWithSignature('ReentrancyGuardReentrantCall()'));
    reentrantModule.attack();
  }

  // ---------- modules cannot rewrite wallet storage ----------

  function test_module_selfCall_to_admin_setter_reverts() public {
    address newOwner = NOT_OWNERS[0];
    vm.expectRevert(MyMultiSigExtended.ModuleSelfCallNotAllowed.selector);
    module.execCall(address(myMultiSig), 0, abi.encodeWithSignature('addOwner(address)', newOwner));
    assertFalse(myMultiSig.isOwner(newOwner));
  }

  function test_module_selfCall_reverts_with_timelock_enabled() public {
    _execFromWallet(abi.encodeWithSignature('setTimelockDelay(uint256)', uint256(60)));
    vm.expectRevert(MyMultiSigExtended.ModuleSelfCallNotAllowed.selector);
    module.execCall(address(myMultiSig), 0, abi.encodeWithSignature('setTimelockDelay(uint256)', uint256(0)));
    assertEq(myMultiSigExtended.timelockDelay(), 60);
  }

  function test_module_selfCall_to_non_sensitive_setter_reverts() public {
    // Not in the sensitive set, but still wallet storage: a module must not
    // cancel pending transactions or burn nonces either.
    vm.expectRevert(MyMultiSigExtended.ModuleSelfCallNotAllowed.selector);
    module.execCall(address(myMultiSig), 0, abi.encodeWithSignature('markNonceAsUsed(uint256)', uint256(42)));
    assertFalse(myMultiSigExtended.isNonceUsed(42));

    vm.expectRevert(MyMultiSigExtended.ModuleSelfCallNotAllowed.selector);
    module.execCall(
      address(myMultiSig),
      0,
      abi.encodeWithSignature('disableModule(address,address)', address(0), address(module))
    );
    assertTrue(myMultiSigExtended.isModule(address(module)));
  }

  function test_module_selfCall_any_payload_reverts(bytes calldata data, uint96 value) public {
    vm.expectRevert(MyMultiSigExtended.ModuleSelfCallNotAllowed.selector);
    module.execCall(address(myMultiSig), value, data);
  }

  function test_module_delegatecall_reverts() public {
    StorageWriter writer = new StorageWriter();
    vm.expectRevert(abi.encodeWithSelector(MyMultiSigExtended.InvalidModuleOperation.selector, uint256(1)));
    vm.prank(address(module));
    myMultiSigExtended.execTransactionFromModule(
      address(myMultiSig),
      0,
      abi.encodeCall(StorageWriter.wipe, ()),
      1
    );
    vm.expectRevert(abi.encodeWithSelector(MyMultiSigExtended.InvalidModuleOperation.selector, uint256(1)));
    vm.prank(address(module));
    myMultiSigExtended.execTransactionFromModule(address(writer), 0, abi.encodeCall(StorageWriter.wipe, ()), 1);
    assertTrue(myMultiSig.isOwner(OWNERS[0]));
  }

  function test_module_unknown_operation_reverts(uint256 operation) public {
    vm.assume(operation != 0);
    vm.expectRevert(abi.encodeWithSelector(MyMultiSigExtended.InvalidModuleOperation.selector, operation));
    vm.prank(address(module));
    myMultiSigExtended.execTransactionFromModule(NOT_OWNERS[0], 0, '', operation);
  }

  function test_module_external_call_stays_instant_with_timelock() public {
    // Ordinary module calls (e.g. session-key actions) are not delayed.
    _execFromWallet(abi.encodeWithSignature('setTimelockDelay(uint256)', uint256(60)));
    vm.deal(address(myMultiSig), 1 ether);
    uint256 before = NOT_OWNERS[1].balance;
    module.execCall(NOT_OWNERS[1], 1 wei, '');
    assertEq(NOT_OWNERS[1].balance, before + 1 wei);
  }

  // ---------- requireTxSuccess on the module path ----------

  function test_module_silent_failure_returns_false_by_default() public {
    // Sending more than the wallet's balance fails without returndata →
    // soft failure: the module call completes and reports success = false.
    uint256 value = address(myMultiSig).balance + 1;
    vm.expectEmit(true, true, true, true);
    emit ModuleTransactionExecuted(address(module), NOT_OWNERS[0], value, '', 0, false);
    module.execCall(NOT_OWNERS[0], value, '');
  }

  function test_module_silent_failure_reverts_when_requireTxSuccess_on() public {
    _execFromWallet(abi.encodeWithSignature('setRequireTxSuccess(bool)', true));
    assertTrue(myMultiSig.requireTxSuccess());
    uint256 value = address(myMultiSig).balance + 1;
    vm.expectRevert(abi.encodeWithSignature('TxSuccessRequired()'));
    module.execCall(NOT_OWNERS[0], value, '');
  }

  // ---------- setRequireTxSuccess is timelock-sensitive ----------

  function test_setRequireTxSuccess_is_default_sensitive() public {
    assertTrue(myMultiSigExtended.isSensitiveSelector(bytes4(keccak256('setRequireTxSuccess(bool)'))));
  }

  function test_setRequireTxSuccess_requires_timelock_when_enabled() public {
    _execFromWallet(abi.encodeWithSignature('setTimelockDelay(uint256)', uint256(60)));
    assertEq(myMultiSigExtended.timelockDelay(), 60);

    bytes memory data = abi.encodeWithSignature('setRequireTxSuccess(bool)', true);
    bytes memory signatures = build_signatures(myMultiSig, _ownersPk(), address(myMultiSig), 0, data, EXEC_GAS);
    uint96 nonceBefore = myMultiSig.nonce();
    vm.prank(OWNERS[0]);
    vm.expectRevert(
      abi.encodeWithSelector(
        MyMultiSigExtended.SensitiveCallRequiresDelay.selector,
        address(myMultiSig),
        bytes4(keccak256('setRequireTxSuccess(bool)')),
        uint256(0)
      )
    );
    myMultiSigExtended.execTransaction(address(myMultiSig), 0, data, EXEC_GAS, nonceBefore, 0, 0, signatures);
    assertFalse(myMultiSig.requireTxSuccess());
  }
}

/// @dev DELEGATECALL payload that would overwrite the wallet's first storage
///      slots if it ever ran in the wallet's context.
contract StorageWriter {
  function wipe() external {
    assembly {
      sstore(0, 0)
      sstore(1, 0)
      sstore(2, 0)
    }
  }
}
