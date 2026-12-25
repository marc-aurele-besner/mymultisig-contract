// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { VoteEncoding } from './shared/VoteEncoding.t.sol';
import { Test } from 'forge-std/Test.sol';
import { MyMultiSig } from '../MyMultiSig.sol';

/// @dev Contract owner that accepts any EIP-1271 signature.
contract AlwaysValidOwner {
  function isValidSignature(bytes32, bytes calldata) external pure returns (bytes4) {
    return 0x1626ba7e;
  }
}

contract TestMyMultiSig_voteSlot is Test {
  // Two owners whose addresses differ only in the top 96 bits.
  address internal constant OWNER_A = address(uint160(0x1111111111111111111111110000000000000001));
  address internal constant OWNER_B = address(uint160(0x2222222222222222222222220000000000000001));

  MyMultiSig internal wallet;

  function setUp() public {
    address impl = address(new AlwaysValidOwner());
    vm.etch(OWNER_A, impl.code);
    vm.etch(OWNER_B, impl.code);
    address[] memory owners = new address[](2);
    owners[0] = OWNER_A;
    owners[1] = OWNER_B;
    wallet = new MyMultiSig('wallet', owners, 2);
  }

  function test_ownersSharingLow64Bits_bothVotesCount() public {
    MyMultiSig.Vote[] memory votes = new MyMultiSig.Vote[](2);
    votes[0] = MyMultiSig.Vote(OWNER_A, hex'01');
    votes[1] = MyMultiSig.Vote(OWNER_B, hex'01');
    bytes memory sigs = VoteEncoding.sortVotes(abi.encode(votes));

    assertTrue(wallet.isValidSignature(address(0xBEEF), 0, '', 100000, 0, 0, sigs));
    assertTrue(wallet.execTransaction(address(0xBEEF), 0, '', 100000, sigs));
    assertEq(wallet.nonce(), 1);
  }
}
