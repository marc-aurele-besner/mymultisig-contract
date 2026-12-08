// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @dev Test helper: the wallet requires the votes of a `signatures` blob to be
///      sorted strictly ascending by owner address. Builders encode their
///      votes in whatever order is convenient, then pass the encoding through
///      `sortVotes`. Addresses compare as numbers, not as mixed-case strings.
library VoteEncoding {
  struct Vote {
    address owner;
    bytes sig;
  }

  /// @param encoded `abi.encode(Vote[])` in any order.
  /// @return The same votes re-encoded sorted ascending by owner (stable, so a
  ///         duplicated owner stays adjacent).
  function sortVotes(bytes memory encoded) internal pure returns (bytes memory) {
    Vote[] memory votes = abi.decode(encoded, (Vote[]));
    for (uint256 i = 1; i < votes.length; ++i) {
      Vote memory key = votes[i];
      uint256 j = i;
      while (j > 0 && votes[j - 1].owner > key.owner) {
        votes[j] = votes[j - 1];
        --j;
      }
      votes[j] = key;
    }
    return abi.encode(votes);
  }
}
