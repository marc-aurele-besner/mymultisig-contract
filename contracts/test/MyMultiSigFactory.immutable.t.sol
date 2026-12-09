// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { Test } from 'forge-std/Test.sol';

import { MyMultiSigFactory } from '../MyMultiSigFactory.sol';
import { MyMultiSigDeployer } from '../MyMultiSigDeployer.sol';
import { MyMultiSigExtendedDeployer } from '../MyMultiSigExtendedDeployer.sol';
import { MyMultiSigAdvancedDeployer } from '../MyMultiSigAdvancedDeployer.sol';

/// @dev The factory is a plain immutable contract: no initialize(), no proxy.
contract TestMyMultiSigFactory_immutable is Test {
  bytes32 constant EIP1967_IMPLEMENTATION_SLOT = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;
  bytes32 constant EIP1967_ADMIN_SLOT = 0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103;

  MyMultiSigFactory public factory;
  MyMultiSigDeployer public simpleDeployer;
  MyMultiSigExtendedDeployer public extendedDeployer;
  MyMultiSigAdvancedDeployer public advancedDeployer;

  function setUp() public {
    simpleDeployer = new MyMultiSigDeployer();
    extendedDeployer = new MyMultiSigExtendedDeployer();
    advancedDeployer = new MyMultiSigAdvancedDeployer(address(extendedDeployer));
    factory = new MyMultiSigFactory(address(simpleDeployer), address(extendedDeployer), address(advancedDeployer));
  }

  function test_initialize_selectorIsAbsent() public {
    // initialize() would be 0x8129fc1c; the factory has no function (or fallback) for it.
    (bool ok, ) = address(factory).call(abi.encodeWithSignature('initialize()'));
    assertFalse(ok);
  }

  function test_factoryAddressHoldsFactoryRuntimeCodeItself() public {
    // Same length as the compiled runtime code: no proxy wrapper.
    // (`runtimeCode` is unavailable with immutables, so read the compiled artifact.)
    assertEq(address(factory).code.length, vm.getDeployedCode('MyMultiSigFactory.sol:MyMultiSigFactory').length);
    // A twin built from the same constructor arguments has identical code.
    MyMultiSigFactory twin = new MyMultiSigFactory(
      address(simpleDeployer),
      address(extendedDeployer),
      address(advancedDeployer)
    );
    assertEq(address(twin).codehash, address(factory).codehash);
    assertGt(address(factory).code.length, 0);
  }

  function test_eip1967SlotsAreZero() public view {
    assertEq(vm.load(address(factory), EIP1967_IMPLEMENTATION_SLOT), bytes32(0));
    assertEq(vm.load(address(factory), EIP1967_ADMIN_SLOT), bytes32(0));
  }

  function test_deployerGettersReturnConstructorArguments() public {
    address a = makeAddr('simple');
    address b = makeAddr('extended');
    address c = makeAddr('advanced');
    MyMultiSigFactory direct = new MyMultiSigFactory(a, b, c);
    assertEq(direct.myMultiSigDeployer(), a);
    assertEq(direct.myMultiSigExtendedDeployer(), b);
    assertEq(direct.myMultiSigAdvancedDeployer(), c);
    assertEq(factory.myMultiSigDeployer(), address(simpleDeployer));
    assertEq(factory.myMultiSigExtendedDeployer(), address(extendedDeployer));
    assertEq(factory.myMultiSigAdvancedDeployer(), address(advancedDeployer));
  }
}
