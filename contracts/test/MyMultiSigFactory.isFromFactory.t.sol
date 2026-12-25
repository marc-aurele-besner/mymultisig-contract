// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { Test } from 'forge-std/Test.sol';

import { MyMultiSigFactory } from '../MyMultiSigFactory.sol';
import { MyMultiSigDeployer } from '../MyMultiSigDeployer.sol';
import { MyMultiSigExtendedDeployer } from '../MyMultiSigExtendedDeployer.sol';
import { MyMultiSigAdvancedDeployer } from '../MyMultiSigAdvancedDeployer.sol';
import { MyMultiSigFactorableModels } from '../libs/MyMultiSigFactorableModels.sol';

contract TestMyMultiSigFactory_isFromFactory is Test {
  string constant CONTRACT_NAME = 'MyMultiSig';
  address constant ENTRY_POINT = 0x0000000071727dE22E5e9D8Bde0DfeC0cEB6A7d7;
  bytes32 constant SALT = keccak256('mymultisig.app/is-from-factory-salt');

  MyMultiSigFactory public factory;
  MyMultiSigDeployer public simpleDeployer;
  MyMultiSigExtendedDeployer public extendedDeployer;
  MyMultiSigAdvancedDeployer public advancedDeployer;
  address public alice = vm.addr(1_001);
  address[] public owners;

  function setUp() public {
    simpleDeployer = new MyMultiSigDeployer();
    extendedDeployer = new MyMultiSigExtendedDeployer();
    advancedDeployer = new MyMultiSigAdvancedDeployer(address(extendedDeployer));
    factory = new MyMultiSigFactory(address(simpleDeployer), address(extendedDeployer), address(advancedDeployer));
    owners.push(vm.addr(1));
    owners.push(vm.addr(2));
  }

  function _assertFromFactory(address wallet, MyMultiSigFactorableModels.CreationType kind) internal view {
    assertTrue(factory.isFromFactory(wallet));
    assertTrue(factory.creationTypeOf(wallet) == kind);
  }

  function _assertUnknown(address account) internal view {
    assertFalse(factory.isFromFactory(account));
    // creationTypeOf / isExtended keep answering SIMPLE / false for an unknown address.
    assertTrue(factory.creationTypeOf(account) == MyMultiSigFactorableModels.CreationType.SIMPLE);
    assertFalse(factory.isExtended(account));
  }

  function _createOneOfEach() internal returns (address[6] memory wallets) {
    vm.startPrank(alice);
    wallets[0] = factory.createMultiSig(CONTRACT_NAME, owners, 1);
    wallets[1] = factory.createDeterministicMultiSig(CONTRACT_NAME, owners, 1, SALT);
    wallets[2] = factory.createMyMultiSigExtended(CONTRACT_NAME, owners, 1, true, ENTRY_POINT);
    wallets[3] = factory.createDeterministicMyMultiSigExtended(CONTRACT_NAME, owners, 1, true, ENTRY_POINT, SALT);
    wallets[4] = factory.createMyMultiSigAdvanced(CONTRACT_NAME, owners, 1, true, ENTRY_POINT);
    wallets[5] = factory.createDeterministicMyMultiSigAdvanced(CONTRACT_NAME, owners, 1, true, ENTRY_POINT, SALT);
    vm.stopPrank();
  }

  function test_createMultiSig_isFromFactory() public {
    vm.prank(alice);
    address wallet = factory.createMultiSig(CONTRACT_NAME, owners, 1);
    _assertFromFactory(wallet, MyMultiSigFactorableModels.CreationType.SIMPLE);
  }

  function test_createDeterministicMultiSig_isFromFactory() public {
    vm.prank(alice);
    address wallet = factory.createDeterministicMultiSig(CONTRACT_NAME, owners, 1, SALT);
    _assertFromFactory(wallet, MyMultiSigFactorableModels.CreationType.SIMPLE);
  }

  function test_createMyMultiSigExtended_isFromFactory() public {
    vm.prank(alice);
    address wallet = factory.createMyMultiSigExtended(CONTRACT_NAME, owners, 1, true, ENTRY_POINT);
    _assertFromFactory(wallet, MyMultiSigFactorableModels.CreationType.EXTENDED);
  }

  function test_createDeterministicMyMultiSigExtended_isFromFactory() public {
    vm.prank(alice);
    address wallet = factory.createDeterministicMyMultiSigExtended(CONTRACT_NAME, owners, 1, true, ENTRY_POINT, SALT);
    _assertFromFactory(wallet, MyMultiSigFactorableModels.CreationType.EXTENDED);
  }

  function test_createMyMultiSigAdvanced_isFromFactory() public {
    vm.prank(alice);
    address wallet = factory.createMyMultiSigAdvanced(CONTRACT_NAME, owners, 1, true, ENTRY_POINT);
    _assertFromFactory(wallet, MyMultiSigFactorableModels.CreationType.ADVANCED);
  }

  function test_createDeterministicMyMultiSigAdvanced_isFromFactory() public {
    vm.prank(alice);
    address wallet = factory.createDeterministicMyMultiSigAdvanced(CONTRACT_NAME, owners, 1, true, ENTRY_POINT, SALT);
    _assertFromFactory(wallet, MyMultiSigFactorableModels.CreationType.ADVANCED);
  }

  function test_unknownAddresses_areNotFromFactory_evenWithWalletsRecorded() public {
    address[6] memory wallets = _createOneOfEach();
    for (uint256 i; i < wallets.length; i++) assertTrue(factory.isFromFactory(wallets[i]));

    _assertUnknown(makeAddr('random'));
    _assertUnknown(address(0));
    _assertUnknown(address(factory));
    _assertUnknown(address(simpleDeployer));
    _assertUnknown(address(extendedDeployer));
    _assertUnknown(address(advancedDeployer));
    _assertUnknown(alice);
  }

  function test_unknownAddress_beforeAnyWallet() public {
    _assertUnknown(makeAddr('random'));
    _assertUnknown(address(0));
    _assertUnknown(address(factory));
  }

  function test_walletFromSimpleDeployerDirectly_isNotFromFactory() public {
    vm.prank(alice);
    address wallet = simpleDeployer.deployMyMultiSig(CONTRACT_NAME, owners, 1);
    assertGt(wallet.code.length, 0);
    _assertUnknown(wallet);
    assertEq(factory.multiSigCount(), 0);
  }

  function test_walletFromExtendedDeployerDirectly_isNotFromFactory() public {
    vm.prank(alice);
    address wallet = extendedDeployer.deployMyMultiSigExtended(CONTRACT_NAME, owners, 1, true, ENTRY_POINT);
    assertGt(wallet.code.length, 0);
    _assertUnknown(wallet);
    assertEq(factory.multiSigCount(), 0);
  }

  function test_walletFromAdvancedDeployerDirectly_isNotFromFactory() public {
    vm.prank(alice);
    address wallet = advancedDeployer.deployMyMultiSigAdvanced(CONTRACT_NAME, owners, 1, true, ENTRY_POINT);
    assertGt(wallet.code.length, 0);
    _assertUnknown(wallet);
    assertEq(factory.multiSigCount(), 0);
  }
}
