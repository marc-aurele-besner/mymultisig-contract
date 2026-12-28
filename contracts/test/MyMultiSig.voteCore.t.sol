// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { Test } from 'forge-std/Test.sol';
import { MyMultiSig } from '../MyMultiSig.sol';

/// @dev Contract owner that accepts any EIP-1271 signature.
contract CoreOwner {
  function isValidSignature(bytes32, bytes calldata) external pure returns (bytes4) {
    return 0x1626ba7e;
  }
}

/// @dev `_checkSignatures` (view) and `_validateSignatureForHash` (mutating)
///      share one vote-counting walk: the view path must write nothing and
///      both paths must give the same answer on the same blob.
contract TestMyMultiSig_voteCore is Test {
  address internal constant A = address(uint160(0x1000000000000000000000000000000000000001));
  address internal constant B = address(uint160(0x2000000000000000000000000000000000000002));
  address internal constant C = address(uint160(0x3000000000000000000000000000000000000003));
  address internal constant TO = address(0xBEEF);
  uint256 internal constant GAS = 100000;

  MyMultiSig internal wallet;

  function setUp() public {
    address impl = address(new CoreOwner());
    vm.etch(A, impl.code);
    vm.etch(B, impl.code);
    vm.etch(C, impl.code);
    address[] memory owners = new address[](3);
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

  function _list(address x, address y) internal pure returns (bytes memory) {
    address[] memory o = new address[](2);
    o[0] = x;
    o[1] = y;
    return _blob(o);
  }

  function _approve(address owner_) internal {
    bytes32 h = wallet.generateHash(TO, 0, '', GAS, 0, 0);
    vm.prank(owner_);
    wallet.approveHash(h);
  }

  /// @dev Runs the view check, then the mutating one in a snapshot, and
  ///      returns both answers.
  function _both(bytes memory sigs) internal returns (bool viewOk, bool execOk) {
    viewOk = wallet.isValidSignature(TO, 0, '', GAS, 0, 0, sigs);
    uint256 snap = vm.snapshotState();
    try wallet.execTransaction(TO, 0, '', GAS, sigs) returns (bool ok) {
      execOk = ok;
    } catch {
      execOk = false;
    }
    vm.revertToState(snap);
  }

  function test_viewPathWritesNothing() public {
    _approve(C);
    bytes memory sigs = _list(A, B);
    bytes32 h = wallet.generateHash(TO, 0, '', GAS, 0, 0);
    vm.record();
    assertTrue(wallet.isValidSignature(TO, 0, '', GAS, 0, 0, sigs));
    (, bytes32[] memory writes) = vm.accesses(address(wallet));
    assertEq(writes.length, 0);
    // The same holds for the EIP-1271 entry point and for a failing blob.
    vm.record();
    wallet.isValidSignature(keccak256('msg'), sigs);
    wallet.isValidSignature(TO, 0, '', GAS, 0, 0, _list(B, A));
    (, writes) = vm.accesses(address(wallet));
    assertEq(writes.length, 0);
    assertEq(wallet.getApprovedOwners(h).length, 1);
  }

  function test_viewDoesNotConsumeVoteSlots() public {
    bytes memory sigs = _list(A, B);
    assertTrue(wallet.isValidSignature(TO, 0, '', GAS, 0, 0, sigs));
    // Had the view consumed the (nonce, owner) slots, execution would count no votes.
    assertTrue(wallet.execTransaction(TO, 0, '', GAS, sigs));
  }

  function test_viewAndExecAgree_sorted() public {
    (bool v, bool e) = _both(_list(A, B));
    assertTrue(v);
    assertTrue(e);
  }

  function test_viewAndExecAgree_reversed() public {
    (bool v, bool e) = _both(_list(B, A));
    assertFalse(v);
    assertFalse(e);
  }

  function test_viewAndExecAgree_duplicated() public {
    (bool v, bool e) = _both(_list(A, A));
    assertFalse(v);
    assertFalse(e);
  }

  function test_viewAndExecAgree_alreadyApprovedVoteIsNotCountedTwice() public {
    _approve(A);
    // A approved on-chain and votes again: one count only, so one more vote is needed.
    (bool v, bool e) = _both(_list(A, B));
    assertTrue(v);
    assertTrue(e);
    (v, e) = _both(_list(A, A));
    assertFalse(v);
    assertFalse(e);
  }

  function test_viewAndExecAgree_approvalOfRemovedOwnerIsSkipped() public {
    _approve(A);
    // Removing A (via the wallet itself) leaves its approval in the list but uncounted.
    vm.prank(address(wallet));
    wallet.removeOwner(B, A);
    (bool v, bool e) = _both(_list(B, C));
    // Only B and C are owners now, threshold 2 -> both votes needed and enough.
    assertTrue(v);
    assertTrue(e);
    (v, e) = _both(_list(B, B));
    assertFalse(v);
    assertFalse(e);
  }

  function test_failedExecKeepsApprovalsAndSuccessPrunesThem() public {
    _approve(A);
    bytes32 h = wallet.generateHash(TO, 0, '', GAS, 0, 0);
    vm.expectRevert(MyMultiSig.InvalidSignatures.selector);
    wallet.execTransaction(TO, 0, '', GAS, _list(A, A));
    assertEq(wallet.getApprovedOwners(h).length, 1);
    assertTrue(wallet.execTransaction(TO, 0, '', GAS, _list(B, C)));
    assertEq(wallet.getApprovedOwners(h).length, 0);
  }

  /// @dev Storage slot of `_ownerNonceSigned` in `MyMultiSig`.
  uint256 internal constant OWNER_NONCE_SIGNED_SLOT = 5;

  function _voteSlotConsumed(uint256 txnNonce, address owner_) internal view returns (bool) {
    uint256 key = (uint256(uint160(owner_)) << 96) | uint256(uint96(txnNonce));
    return vm.load(address(wallet), keccak256(abi.encode(key, OWNER_NONCE_SIGNED_SLOT))) != bytes32(0);
  }

  /// @dev Votes are recorded after every owner's EIP-1271 check has run, so a
  ///      contract owner's check never sees the vote slots of the same call.
  ///      The execution still succeeds and consumes exactly the counted slots.
  function test_eip1271OwnersAmongSigners_execSucceedsAndConsumesCountedSlots() public {
    uint256 txnNonce = wallet.nonce();
    assertFalse(_voteSlotConsumed(txnNonce, A));
    assertFalse(_voteSlotConsumed(txnNonce, B));
    assertFalse(_voteSlotConsumed(txnNonce, C));
    assertTrue(wallet.execTransaction(TO, 0, '', GAS, _list(A, B)));
    assertTrue(_voteSlotConsumed(txnNonce, A));
    assertTrue(_voteSlotConsumed(txnNonce, B));
    assertFalse(_voteSlotConsumed(txnNonce, C));
  }
}
