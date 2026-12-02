// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @title EthRejecter
/// @notice Test recipient that bounces every ETH transfer with an empty revert,
///         so a wallet call to it fails WITHOUT revert data (the "silent
///         failure" branch of the exec paths).
contract EthRejecter {
  receive() external payable {
    revert();
  }
}
