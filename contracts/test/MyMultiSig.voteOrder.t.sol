// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { Test } from 'forge-std/Test.sol';
import { MyMultiSig } from '../MyMultiSig.sol';

/// @dev Contract owner that accepts any EIP-1271 signature, so the tests
///      exercise ordering alone and owners sort by their contract address.
contract OrderOwner {
  function isValidSignature(bytes32, bytes calldata) external pure returns (bytes4) {
    return 0x1626ba7e;
  }
}

/// @dev Off-chain votes must be sorted strictly ascending by owner address.
contract TestMyMultiSig_voteOrder is Test {
  address internal constant A = address(uint160(0x1000000000000000000000000000000000000001));
  address internal constant B = address(uint160(0x2000000000000000000000000000000000000002));
  address internal constant C = address(uint160(0x3000000000000000000000000000000000000003));
  address internal constant TO = address(0xBEEF);
  uint256 internal constant GAS = 100000;

  MyMultiSig internal wallet;

  function setUp() public {
    address impl = address(new OrderOwner());
    vm.etch(A, impl.code);
    vm.etch(B, impl.code);
    vm.etch(C, impl.code);
    address[] memory owners = new address[](3);
    // Registration order is deliberately not the sort order.
    owners[0] = C;
    owners[1] = A;
    owners[2] = B;
    wallet = new MyMultiSig('wallet', owners, 2);
  }

  function _blob(address[] memory order) internal pure returns (bytes memory) {
    MyMultiSig.Vote[] memory votes = new MyMultiSig.Vote[](order.length);
    for (uint256 i; i < order.length; ++i) votes[i] = MyMultiSig.Vote(order[i], hex'01');
    return abi.encode(votes);
  }

  function _two(address x, address y) internal pure returns (bytes memory) {
    address[] memory o = new address[](2);
    o[0] = x;
    o[1] = y;
    return _blob(o);
  }

  function _three(address x, address y, address z) internal pure returns (bytes memory) {
    address[] memory o = new address[](3);
    o[0] = x;
    o[1] = y;
    o[2] = z;
    return _blob(o);
  }

  function _valid(bytes memory sigs) internal view returns (bool) {
    return wallet.isValidSignature(TO, 0, '', GAS, 0, 0, sigs);
  }

  function _eip1271(bytes memory sigs) internal view returns (bool) {
    bytes32 h = keccak256('msg');
    return wallet.isValidSignature(h, sigs) == 0x1626ba7e;
  }

  // --- sorted votes pass ---

  function test_sortedVotesPass() public {
    bytes memory sigs = _two(A, B);
    assertTrue(_valid(sigs));
    assertTrue(_eip1271(sigs));
    assertTrue(wallet.execTransaction(TO, 0, '', GAS, sigs));
    assertEq(wallet.nonce(), 1);
  }

  // --- reversed fails ---

  function test_reversedVotesFail() public {
    bytes memory sigs = _two(B, A);
    assertFalse(_valid(sigs));
    assertFalse(_eip1271(sigs));
    vm.expectRevert(MyMultiSig.InvalidSignatures.selector);
    wallet.execTransaction(TO, 0, '', GAS, sigs);
  }

  // --- duplicated owner fails ---

  function test_duplicatedOwnerFails() public {
    bytes memory sigs = _two(A, A);
    assertFalse(_valid(sigs));
    assertFalse(_eip1271(sigs));
    vm.expectRevert(MyMultiSig.InvalidSignatures.selector);
    wallet.execTransaction(TO, 0, '', GAS, sigs);
  }

  // --- one misordered pair fails even with enough valid votes ---

  function test_misorderedPairFailsDespiteEnoughValidVotes() public {
    bytes memory sigs = _three(B, A, C);
    assertFalse(_valid(sigs));
    assertFalse(_eip1271(sigs));
    vm.expectRevert(MyMultiSig.InvalidSignatures.selector);
    wallet.execTransaction(TO, 0, '', GAS, sigs);
  }

  // --- an out-of-order vote after the threshold is reached is not examined ---

  function test_misorderedVoteAfterThresholdIsIgnored() public {
    bytes memory sigs = _three(A, B, A);
    assertTrue(_valid(sigs));
    assertTrue(_eip1271(sigs));
    assertTrue(wallet.execTransaction(TO, 0, '', GAS, sigs));
  }

  // --- on-chain approvals + sorted off-chain votes, wherever the approver sorts ---

  function _approve(address owner_) internal {
    bytes32 h = wallet.generateHash(TO, 0, '', GAS, 0, 0);
    vm.prank(owner_);
    wallet.approveHash(h);
  }

  function test_approverSortingLastPlusSortedVote() public {
    _approve(C);
    bytes memory sigs = _blob(_one(A));
    assertTrue(_valid(sigs));
    assertTrue(wallet.execTransaction(TO, 0, '', GAS, sigs));
  }

  function test_approverSortingFirstPlusSortedVote() public {
    _approve(A);
    bytes memory sigs = _blob(_one(B));
    assertTrue(_valid(sigs));
    assertTrue(wallet.execTransaction(TO, 0, '', GAS, sigs));
  }

  function test_approverSortingInMiddlePlusSortedVotes() public {
    _approve(B);
    // B's own vote is skipped as already approved but is still ordered.
    bytes memory sigs = _two(A, B);
    assertTrue(_valid(sigs));
    assertTrue(wallet.execTransaction(TO, 0, '', GAS, sigs));
  }

  function test_approvalsDoNotRescueMisorderedVotes() public {
    _approve(C);
    // C's vote is skipped (already approved) but still examined for order,
    // so A after C fails although A alone would reach the threshold.
    bytes memory sigs = _two(C, A);
    assertFalse(_valid(sigs));
    vm.expectRevert(MyMultiSig.InvalidSignatures.selector);
    wallet.execTransaction(TO, 0, '', GAS, sigs);
  }

  function test_thresholdFromApprovalsOnlyIgnoresVoteOrder() public {
    _approve(A);
    _approve(B);
    // Threshold already reached by approvals: votes are never examined.
    bytes memory sigs = _two(C, C);
    assertTrue(_valid(sigs));
    assertTrue(wallet.execTransaction(TO, 0, '', GAS, sigs));
  }

  function _one(address x) internal pure returns (address[] memory o) {
    o = new address[](1);
    o[0] = x;
  }

  // --- a failed ordering check leaves approvals unpruned ---

  function test_failedOrderingDoesNotPruneApprovals() public {
    _approve(C);
    vm.expectRevert(MyMultiSig.InvalidSignatures.selector);
    wallet.execTransaction(TO, 0, '', GAS, _two(C, A));
    assertEq(wallet.getApprovedOwners(wallet.generateHash(TO, 0, '', GAS, 0, 0)).length, 1);
  }
}
