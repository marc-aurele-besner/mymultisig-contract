// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { Helper } from './shared/helper.t.sol';
import { MyMultiSigExtended } from '../MyMultiSigExtended.sol';

/// @title MyMultiSigExtendedTakeOverTest
/// @notice `takeOverOwnership(prevOwner, owner)`: the delegate of an
///         inactive owner takes that owner's seat, naming the entry that
///         points at it in the owners linked list instead of the contract
///         walking the list.
contract MyMultiSigExtendedTakeOverTest is Helper {
  MyMultiSigExtended internal wallet;
  address internal delegate = address(0xde1e);
  uint256 internal constant WINDOW = 8 days;

  function setUp() public {
    (myMultiSigFactory, myMultiSig) = initialize_tests(LOG_LEVEL, TestType.TestWithFactory);

    address[] memory owners = new address[](3);
    owners[0] = OWNERS[0];
    owners[1] = OWNERS[1];
    owners[2] = OWNERS[2];
    wallet = new MyMultiSigExtended('TakeOverWallet', owners, 2, ONLY_OWNERS_REQUEST, address(0xe47));
  }

  /// @dev Delegates `owner_` to `delegate` and lets the window run out.
  function _makeInactive(address owner_) internal {
    uint256 start = 1_000_000;
    vm.warp(start);
    vm.prank(address(wallet));
    wallet.setOwnerSettings(owner_, WINDOW, delegate);
    vm.warp(start + WINDOW + 1);
  }

  function _takeOverAt(uint256 position_) internal {
    address[] memory before_ = wallet.getOwners();
    address target = before_[position_];
    address prev = position_ == 0 ? SENTINEL_OWNER : before_[position_ - 1];
    assertEq(help_prevOwner(wallet, target), prev);
    _makeInactive(target);

    vm.prank(delegate);
    wallet.takeOverOwnership(prev, target);

    address[] memory after_ = wallet.getOwners();
    assertEq(after_.length, before_.length);
    for (uint256 i; i < before_.length; ++i) {
      assertEq(after_[i], i == position_ ? delegate : before_[i]);
    }
    assertFalse(wallet.isOwner(target));
    assertTrue(wallet.isOwner(delegate));
    assertEq(wallet.ownerCount(), 3);
    assertEq(wallet.ownerSettings(delegate).delegate, address(0));
    assertEq(wallet.ownerSettings(delegate).lastAction, block.timestamp);
  }

  function test_takeOver_first_owner_prevOwner_is_sentinel() public {
    _takeOverAt(0);
  }

  function test_takeOver_middle_owner() public {
    _takeOverAt(1);
  }

  function test_takeOver_last_owner() public {
    _takeOverAt(2);
  }

  // ---------- wrong prevOwner ----------

  function _expectInvalidPrev(address prev_, address target_) internal {
    _makeInactive(target_);
    vm.prank(delegate);
    vm.expectRevert(abi.encodeWithSignature('InvalidPrevOwner()'));
    wallet.takeOverOwnership(prev_, target_);
    assertTrue(wallet.isOwner(target_));
    assertFalse(wallet.isOwner(delegate));
  }

  function test_takeOver_prevOwner_the_owner_itself_reverts() public {
    address target = wallet.getOwners()[1];
    _expectInvalidPrev(target, target);
  }

  function test_takeOver_prevOwner_another_owner_reverts() public {
    address[] memory list = wallet.getOwners();
    // The entry two places before the last owner does not point at it.
    _expectInvalidPrev(list[0], list[2]);
  }

  function test_takeOver_prevOwner_sentinel_for_middle_owner_reverts() public {
    _expectInvalidPrev(SENTINEL_OWNER, wallet.getOwners()[1]);
  }

  function test_takeOver_prevOwner_non_owner_reverts() public {
    _expectInvalidPrev(address(0xbeef), wallet.getOwners()[1]);
  }

  function test_takeOver_prevOwner_zero_address_reverts() public {
    _expectInvalidPrev(address(0), wallet.getOwners()[1]);
  }

  // ---------- existing checks keep their own errors ----------

  function test_takeOver_not_an_owner_reverts() public {
    _makeInactive(OWNERS[0]);
    vm.prank(delegate);
    vm.expectRevert(abi.encodeWithSignature('OwnerIsNotAnOwner()'));
    wallet.takeOverOwnership(SENTINEL_OWNER, address(0xbeef));
  }

  function test_takeOver_sender_not_delegate_reverts() public {
    address target = wallet.getOwners()[1];
    _makeInactive(target);
    address prev = help_prevOwner(wallet, target);
    vm.prank(address(0xbad));
    vm.expectRevert(abi.encodeWithSignature('SenderNotDelegatee()'));
    wallet.takeOverOwnership(prev, target);
  }

  function test_takeOver_owner_still_active_reverts() public {
    address target = wallet.getOwners()[1];
    _makeInactive(target);
    vm.warp(block.timestamp - 2);
    address prev = help_prevOwner(wallet, target);
    vm.prank(delegate);
    vm.expectRevert(abi.encodeWithSignature('OwnerStillActive()'));
    wallet.takeOverOwnership(prev, target);
  }

  /// @dev The owner checks run before the prevOwner check, so a wrong
  ///      prevOwner never masks the more specific error.
  function test_takeOver_checks_run_before_prevOwner_validation() public {
    address target = wallet.getOwners()[1];
    _makeInactive(target);
    vm.prank(address(0xbad));
    vm.expectRevert(abi.encodeWithSignature('SenderNotDelegatee()'));
    wallet.takeOverOwnership(address(0xbeef), target);
  }
}
