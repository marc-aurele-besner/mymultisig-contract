// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @title ITransactionGuard
/// @notice Pluggable guard called by `MyMultiSigExtended` before (and
///         optionally after) every wallet-driven and module-driven call.
///         `checkTransaction` MUST revert to block; any other return is
///         treated as allowed. A `checkAfterExecution` failure is logged
///         via `PostExecutionGuardFailed`; when the wallet set the guard
///         with `setStrictGuard`, it reverts the whole transaction instead.
interface ITransactionGuard {
  /// @notice Pre-call gate. Validate `(to, value, data)` and EITHER return
  ///         silently to allow OR revert to block. The wallet wraps any
  ///         revert into `GuardReverted(guard, reason)`.
  /// @dev    The wallet forwards full remaining gas. Implementations
  ///         SHOULD gas-limit their own work. Only a revert is meaningful.
  function checkTransaction(address to, uint256 value, bytes calldata data) external;

  /// @notice Post-call hook, run after a successful call. In the default
  ///         mode the wallet catches a revert and logs it
  ///         (`PostExecutionGuardFailed`); in strict mode (`setStrictGuard`)
  ///         a revert reverts the whole transaction with
  ///         `GuardReverted(guard, reason)`, so the guard can enforce
  ///         post-conditions.
  function checkAfterExecution(bytes32 txHash, bool success) external;
}
