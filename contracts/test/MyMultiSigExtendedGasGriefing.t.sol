// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { VoteEncoding } from './shared/VoteEncoding.t.sol';
import { Helper } from './shared/helper.t.sol';
import { MyMultiSigExtended } from '../MyMultiSigExtended.sol';
import './shared/mocks/MockEntryPoint.t.sol';

/// @dev Accepts ETH and does ~1M gas of fresh-slot SSTOREs per call, so it
///      only succeeds when it is really given that much gas.
contract GasHungryTarget {
  uint256 public done;
  mapping(uint256 => uint256) internal s;

  receive() external payable {
    for (uint256 i = 1; i <= 45; i++) s[i] = i;
    ++done;
  }
}

/// @title Pre-call gas guard (EIP-150 gas griefing)
/// @notice A caller that supplies too little gas must never be able to make
///         the inner call fail silently and consume the nonce / schedule.
contract MyMultiSigExtendedGasGriefingTest is Helper {
  MyMultiSigExtended internal wallet;
  GasHungryTarget internal target;
  uint256 internal constant TXN_GAS = 1_200_000;
  uint256 internal constant DELAY = 1 days;

  function setUp() public {
    (myMultiSigFactory, myMultiSig) = initialize_tests(LOG_LEVEL, TestType.TestWithFactory);
    address[] memory owners = new address[](2);
    owners[0] = OWNERS[0];
    owners[1] = OWNERS[1];
    wallet = new MyMultiSigExtended('GasWallet', owners, 2, ONLY_OWNERS_REQUEST, address(new MockEntryPoint()));
    vm.deal(address(wallet), 10 ether);
    target = new GasHungryTarget();
  }

  function _sign(uint256 value, uint256 nonce_) internal returns (bytes memory) {
    bytes32 domainSeparator = build_domainSeparator(wallet, wallet.name());
    bytes32 typehash = keccak256(
      'Transaction(address to,uint256 value,bytes data,uint256 gas,uint96 nonce,uint256 validUntil,uint8 operation)'
    );
    bytes32 structHash = keccak256(
      abi.encode(typehash, address(target), value, keccak256(''), TXN_GAS, nonce_, uint256(0), uint8(0))
    );
    Vote[] memory votes = new Vote[](2);
    votes[0] = Vote({ owner: OWNERS[0], sig: signature_signHashed(OWNERS_PK[0], domainSeparator, structHash) });
    votes[1] = Vote({ owner: OWNERS[1], sig: signature_signHashed(OWNERS_PK[1], domainSeparator, structHash) });
    return VoteEncoding.sortVotes(abi.encode(votes));
  }

  function _schedule() internal returns (uint256, bytes32) {
    vm.startPrank(address(wallet));
    wallet.setTimelockDelay(DELAY);
    wallet.setSensitiveValueThreshold(2 ether);
    vm.stopPrank();
    uint256 nonce_ = wallet.nonce();
    bytes memory sigs = _sign(5 ether, nonce_);
    bytes32 txHash = _doSchedule(nonce_, sigs);
    vm.warp(block.timestamp + DELAY);
    return (nonce_, txHash);
  }

  function _doSchedule(uint256 nonce_, bytes memory sigs) internal returns (bytes32) {
    vm.prank(OWNERS[0]);
    return wallet.scheduleTransaction(address(target), 5 ether, '', TXN_GAS, nonce_, 0, sigs);
  }

  function _execScheduledCall(uint256 n) internal view returns (bytes memory) {
    return abi.encodeCall(wallet.executeScheduled, (address(target), 5 ether, '', TXN_GAS, n, 0));
  }

  function test_executeScheduled_lowGas_revertsAndStaysRetryable() public {
    (uint256 n, bytes32 txHash) = _schedule();
    bytes memory callData = _execScheduledCall(n);
    uint256 ready = wallet.scheduledReadyAt(txHash);
    assertTrue(ready != 0 && ready != type(uint256).max);

    // Sweep caller gas from far too little to plenty. Every attempt must
    // either revert (schedule untouched) or actually move the funds.
    for (uint256 g = 700_000; g <= 1_500_000; g += 20_000) {
      uint256 snap = vm.snapshotState();
      (bool ok, bytes memory ret) = address(wallet).call{ gas: g }(callData);
      if (ok) {
        assertEq(target.done(), 1, 'success must have run the inner call');
        assertEq(address(target).balance, 5 ether);
      } else {
        assertEq(target.done(), 0);
        assertEq(address(target).balance, 0);
        assertEq(wallet.scheduledReadyAt(txHash), ready, 'schedule must stay retryable');
        assertTrue(ret.length == 0 || bytes4(ret) == bytes4(abi.encodeWithSignature('NotEnoughGas()')));
      }
      vm.revertToState(snap);
    }

    // Enough gas: the retry still works after any number of failed attempts.
    wallet.executeScheduled(address(target), 5 ether, '', TXN_GAS, n, 0);
    assertEq(target.done(), 1);
    assertEq(address(target).balance, 5 ether);
  }

  function test_executeScheduled_pocGas_noSilentFailure() public {
    (uint256 n, bytes32 txHash) = _schedule();
    // The audit PoC: ~730k caller gas for a call needing ~1.1M.
    (bool ok, bytes memory ret) = address(wallet).call{ gas: 730_000 }(_execScheduledCall(n));
    assertFalse(ok);
    assertEq(ret, abi.encodeWithSignature('NotEnoughGas()'));
    assertTrue(wallet.scheduledReadyAt(txHash) != type(uint256).max);
  }

  function _execTxCall(uint256 n, bytes memory sigs) internal view returns (bytes memory) {
    return
      abi.encodeWithSignature(
        'execTransaction(address,uint256,bytes,uint256,uint256,uint256,uint8,bytes)',
        address(target),
        1 ether,
        bytes(''),
        TXN_GAS,
        n,
        uint256(0),
        uint8(0),
        sigs
      );
  }

  function test_execTransaction_lowGas_doesNotBurnNonce() public {
    uint256 n = wallet.nonce();
    bytes memory sigs = _sign(1 ether, n);
    bytes memory callData = _execTxCall(n, sigs);
    vm.prank(OWNERS[0]);
    (bool ok, bytes memory ret) = address(wallet).call{ gas: 730_000 }(callData);
    assertFalse(ok);
    assertEq(ret, abi.encodeWithSignature('NotEnoughGas()'));
    assertEq(wallet.nonce(), n, 'nonce must not be consumed');

    vm.prank(OWNERS[0]);
    (ok, ) = address(wallet).call(callData);
    assertTrue(ok);
    assertEq(target.done(), 1);
  }
}
