// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { Test } from 'forge-std/Test.sol';

import { MyMultiSigFactory } from '../MyMultiSigFactory.sol';
import { MyMultiSigDeployer } from '../MyMultiSigDeployer.sol';
import { MyMultiSigExtendedDeployer } from '../MyMultiSigExtendedDeployer.sol';
import { MyMultiSigAdvancedDeployer } from '../MyMultiSigAdvancedDeployer.sol';

contract TestMyMultiSigFactory_nonPayable is Test {
  string constant CONTRACT_NAME = 'MyMultiSig';
  address constant ENTRY_POINT = 0x0000000071727dE22E5e9D8Bde0DfeC0cEB6A7d7;
  bytes32 constant SALT = keccak256('mymultisig.app/non-payable-salt');

  MyMultiSigFactory public factory;
  address public alice = vm.addr(1_001);
  address[] public owners;

  function setUp() public {
    MyMultiSigDeployer simpleDeployer = new MyMultiSigDeployer();
    MyMultiSigExtendedDeployer extendedDeployer = new MyMultiSigExtendedDeployer();
    MyMultiSigAdvancedDeployer advancedDeployer = new MyMultiSigAdvancedDeployer(address(extendedDeployer));
    factory = new MyMultiSigFactory(address(simpleDeployer), address(extendedDeployer), address(advancedDeployer));
    owners.push(vm.addr(1));
    owners.push(vm.addr(2));
    vm.deal(alice, 10 ether);
  }

  // Low-level call with value: the selector of a non-payable function must revert.
  function _callWithValue(bytes memory data) internal returns (bool ok) {
    vm.prank(alice);
    (ok, ) = address(factory).call{ value: 1 wei }(data);
  }

  function _callNoValue(bytes memory data) internal returns (bool ok) {
    vm.prank(alice);
    (ok, ) = address(factory).call(data);
  }

  function _allCalls() internal view returns (bytes[6] memory calls) {
    calls[0] = abi.encodeCall(factory.createMultiSig, (CONTRACT_NAME, owners, 1));
    calls[1] = abi.encodeCall(factory.createDeterministicMultiSig, (CONTRACT_NAME, owners, 1, SALT));
    calls[2] = abi.encodeCall(factory.createMyMultiSigExtended, (CONTRACT_NAME, owners, 1, true, ENTRY_POINT));
    calls[3] = abi.encodeCall(
      factory.createDeterministicMyMultiSigExtended,
      (CONTRACT_NAME, owners, 1, true, ENTRY_POINT, SALT)
    );
    calls[4] = abi.encodeCall(factory.createMyMultiSigAdvanced, (CONTRACT_NAME, owners, 1, true, ENTRY_POINT));
    calls[5] = abi.encodeCall(
      factory.createDeterministicMyMultiSigAdvanced,
      (CONTRACT_NAME, owners, 1, true, ENTRY_POINT, SALT)
    );
  }

  function test_createMultiSig_revertsWithValue() public {
    assertFalse(_callWithValue(_allCalls()[0]));
  }

  function test_createDeterministicMultiSig_revertsWithValue() public {
    assertFalse(_callWithValue(_allCalls()[1]));
  }

  function test_createMyMultiSigExtended_revertsWithValue() public {
    assertFalse(_callWithValue(_allCalls()[2]));
  }

  function test_createDeterministicMyMultiSigExtended_revertsWithValue() public {
    assertFalse(_callWithValue(_allCalls()[3]));
  }

  function test_createMyMultiSigAdvanced_revertsWithValue() public {
    assertFalse(_callWithValue(_allCalls()[4]));
  }

  function test_createDeterministicMyMultiSigAdvanced_revertsWithValue() public {
    assertFalse(_callWithValue(_allCalls()[5]));
  }

  function test_revertsWithValue_leaveNoWalletAndNoBalance() public {
    bytes[6] memory calls = _allCalls();
    for (uint256 i; i < calls.length; i++) {
      assertFalse(_callWithValue(calls[i]));
    }
    assertEq(factory.multiSigCount(), 0);
    assertEq(address(factory).balance, 0);
    assertEq(alice.balance, 10 ether);
  }

  function test_eachCreateStillWorksWithZeroValue() public {
    bytes[6] memory calls = _allCalls();
    // Deterministic variants reuse SALT with different constructor args / deployers,
    // so every call produces a distinct address.
    for (uint256 i; i < calls.length; i++) {
      assertTrue(_callNoValue(calls[i]), 'create with zero value failed');
      assertEq(factory.multiSigCount(), i + 1);
      assertGt(factory.multiSig(i).code.length, 0);
    }
    assertEq(address(factory).balance, 0);
  }

  function test_plainEthTransferReverts() public {
    vm.prank(alice);
    (bool ok, ) = address(factory).call{ value: 1 wei }('');
    assertFalse(ok);
    assertEq(address(factory).balance, 0);
  }

  function test_plainEthTransferWithDataReverts() public {
    vm.prank(alice);
    (bool ok, ) = address(factory).call{ value: 1 wei }(hex'deadbeef');
    assertFalse(ok);
    assertEq(address(factory).balance, 0);
  }
}
