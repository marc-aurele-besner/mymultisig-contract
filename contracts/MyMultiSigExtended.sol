// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import '@openzeppelin/contracts/utils/cryptography/ECDSA.sol';
import '@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol';
import './MyMultiSig.sol';
import './interfaces/ITransactionGuard.sol';
import './interfaces/IAccount.sol';
import './interfaces/IEntryPoint.sol';
import './interfaces/PackedUserOperation.sol';

/// @title MyMultiSigExtended
/// @notice Extends `MyMultiSig` with inactivity / delegate handover,
///         opt-in features (timelock, guard, allowlist, allowance,
///         modules — all disabled by default), an `operation` byte on
///         `execTransaction` (0 = CALL, 1 = DELEGATECALL gated to
///         `to == address(this)`), and ERC-4337 v0.7 account abstraction.
/// @dev    Storage is appended at the END of each release so later
///         versions never collide with earlier storage slots.
contract MyMultiSigExtended is MyMultiSig, IAccount {
  // --- v0.3.0 state ---
  bool private _onlyOwnerRequest;
  uint256 private _minimumTransferInactiveOwnershipAfter;

  struct OwnerSettings {
    uint256 lastAction;
    uint256 transferInactiveOwnershipAfter;
    address delegate;
  }
  mapping(address => OwnerSettings) private _ownerSettings;
  mapping(address => bool) private _ownersOrDelegates;
  mapping(uint256 => bool) private _noncesUsed;

  // --- v0.4.0 storage ---

  // Hot-path feature gates. `_guard`, `_allowedTargetsEnabled` and
  // `_timelockDelay` are all read by `_preExecChecks` on EVERY
  // `execTransaction`, so they share a single storage slot
  // (160 + 8 + 88 bits) and the gates pay one cold SLOAD per exec. The
  // uint88 delay caps at ~9.8e18 years — effectively unbounded;
  // `setTimelockDelay` enforces the cap.
  address internal _guard;
  bool internal _allowedTargetsEnabled; // flipped on by the first `setAllowedTarget(target, true)`; reset only by `disableAllowlist`
  uint88 internal _timelockDelay; // 0 = disabled

  // Timelock
  uint256 internal _sensitiveValueThreshold; // 0 = value-cap disabled
  /// @dev Tri-state override of the built-in default sensitive-selector set
  ///      (see `_isDefaultSensitiveSelector`): 0 = use the default set,
  ///      1 = forced sensitive, 2 = forced not sensitive. The default set
  ///      lives in code, not storage, so wallet deployment pays no
  ///      per-selector SSTOREs.
  mapping(bytes4 => uint8) internal _sensitiveSelectorOverride;
  mapping(bytes32 => uint256) internal _readyAt; // 0 = unscheduled, max = executed
  mapping(bytes32 => uint256) internal _scheduledValidUntil;

  // Guard / allowlist
  mapping(address => bool) internal _allowedTargets;

  // Allowance
  bool internal _dailyLimitsEnabled; // true while at least one owner has a non-zero daily limit (see _dailyLimitOwnerCount)
  mapping(address => uint256) internal _dailyLimitPerOwner;
  mapping(address => uint256) internal _dailySpentByOwner;
  mapping(address => uint256) internal _lastPeriodResetByOwner;

  // Modules
  address internal _modulesHead;
  mapping(address => address) internal _modulesNext;
  mapping(address => bool) internal _isModule;

  // --- v0.5.0 storage ---

  /// @dev Dedicated nonce for `execTransactionWithSpendingAllowance`. Kept
  ///      separate from `_txnNonce` so a single-signer allowance spend never
  ///      invalidates pending threshold-signed transactions.
  uint96 internal _allowanceNonce;
  /// @dev Number of owners with a non-zero `_dailyLimitPerOwner` entry.
  ///      `_dailyLimitsEnabled` is derived from this count so clearing the
  ///      last limit turns the feature flag back off.
  uint256 internal _dailyLimitOwnerCount;
  /// @dev Per-token amount at or above which a fungible token call
  ///      (`transfer`, `transferFrom`, `approve`, `increaseAllowance`) to
  ///      that token is sensitive. `0` = every amount is sensitive.
  mapping(address => uint256) internal _tokenSensitiveThreshold;
  /// @dev Strict guard mode, set by `setStrictGuard` and cleared by
  ///      `setGuard`: when true, a reverting `checkAfterExecution` reverts
  ///      the whole transaction.
  bool internal _strictGuard;

  /// @dev Transient-storage slot set by `executeScheduled` while it runs a
  ///      scheduled payload, so the inner calls of a scheduled batch skip
  ///      the timelock reverse-route they already waited out.
  bytes32 private constant _SCHEDULED_EXEC_SLOT = keccak256('mymultisig.extended.scheduledExec');

  // --- v0.3.0 custom errors ---
  error NonceAlreadyUsed();
  error TransferInactiveOwnershipTooShort();
  error TransferInactiveOwnershipBelowMinimum();
  error OwnerMustBeAnOwner();
  error OwnerIsNotAnOwner();
  error DelegateeCannotBeZero();
  error DelegateeAlreadyOwnerOrDelegatee();
  error SenderNotDelegatee();
  error OwnerStillActive();

  // --- v0.4.0 custom errors ---
  // Timelock
  error TimelockNotReady(bytes32 txHash, uint256 readyAt, uint256 blockTimestamp);
  error SensitiveCallRequiresDelay(address to, bytes4 selector, uint256 value);
  error ZeroDelayForSensitive();
  /// @notice `setTimelockDelay` rejects delays above `type(uint88).max`
  ///         (~9.8e18 years) — the delay shares a packed slot with the
  ///         guard address and allowlist flag. Any real-world delay fits.
  error DelayTooLong();
  error AlreadyScheduled(bytes32 txHash);
  error NotScheduled(bytes32 txHash);
  error NotSensitive();
  error ScheduleExpired(bytes32 txHash, uint256 scheduledValidUntil);

  // Guard / allowlist
  error GuardReverted(address guard, bytes reason);
  error GuardIsZeroAddress();
  error TargetNotAllowed(address to);
  error TargetIsZeroAddress();

  // Allowance
  error DailySpendingLimitExceeded(address owner, uint256 requested, uint256 remaining);
  error AllowanceRequiresSingleSigner();
  error AllowanceLimitNotSet(address owner);

  // Modules
  error NotAModule(address caller);
  error ModuleAlreadyEnabled(address module);
  error ModuleIsZeroAddress();
  error ModulePrevMismatch(address prev, address module);
  error ModuleNotFound(address module);
  error InvalidModuleOperation(uint256 operation);
  error ModuleSelfCallNotAllowed();

  // --- v0.5.0 custom errors ---
  error InvalidOperation(uint8 operation);
  error NotEntryPoint();
  error RequiresOperationByte();
  /// @notice `scheduleTransaction` only accepts the wallet's current nonce:
  ///         scheduling consumes the nonce exactly like a direct
  ///         `execTransaction`, so a schedule signed against any other nonce
  ///         is rejected up front instead of silently desynchronizing the
  ///         nonce sequence.
  error ScheduleNonceNotCurrent(uint256 provided, uint256 current);
  /// @notice The single-signer allowance path may not target the wallet
  ///         itself: a self-call would reach the `onlyThis` admin surface
  ///         with one signature instead of threshold consensus.
  error AllowanceSelfCallNotAllowed();
  /// @notice The single-signer allowance path only moves the native coin:
  ///         its daily cap is denominated in wei, so call data (token
  ///         transfers, approvals, arbitrary contract calls) is rejected.
  error AllowanceDataNotAllowed();
  /// @notice The single-signer allowance path may not target an enabled
  ///         module or the ERC-4337 EntryPoint: both hold privileged roles
  ///         toward the wallet, so funding or triggering them takes the
  ///         threshold.
  error AllowanceTargetNotAllowed(address to);
  /// @notice An `execTransaction` call bound to a nonce below the wallet's
  ///         current `nonce()`. Every nonce below `nonce()` is consumed —
  ///         by an execution, a schedule, or `incrementNonce` — so
  ///         signatures collected for it can never be executed.
  error NonceTooLow(uint256 provided, uint256 current);
  /// @notice An `execTransaction` call bound to a nonce that does not fit
  ///         the wallet's `uint96` nonce space.
  error NonceOutOfRange(uint256 provided);

  // --- v0.4.0 events (v0.3.0 events live in MyMultiSig.sol) ---

  event TimelockDelaySet(uint256 delay);
  event SensitiveValueThresholdSet(uint256 threshold);
  event SensitiveSelectorSet(bytes4 indexed selector, bool isSensitive);
  event TokenSensitiveThresholdSet(address indexed token, uint256 threshold);
  event TransactionScheduled(bytes32 indexed txHash, uint256 readyAt, address indexed submitter);
  event ScheduledTransactionExecuted(bytes32 indexed txHash, address indexed submitter);
  event ScheduledTransactionCancelled(bytes32 indexed txHash, address indexed canceller);

  event GuardSet(address indexed guard);
  /// @notice Emitted with every `GuardSet`: `true` when the guard was set by
  ///         `setStrictGuard`, `false` when set by `setGuard`.
  event GuardStrictModeSet(bool strict);
  event PostExecutionGuardFailed(address indexed guard, bytes reason);
  event AllowedTargetSet(address indexed target, bool allowed);
  event AllowlistDisabled();

  event DailySpendingLimitSet(address indexed owner, uint256 limit);

  event ModuleEnabled(address indexed module);
  event ModuleDisabled(address indexed module);
  event ModuleTransactionExecuted(
    address indexed module,
    address indexed to,
    uint256 indexed value,
    bytes data,
    uint256 operation,
    bool success
  );

  // ---------------------------------------------------------------------------
  // Constructor
  // ---------------------------------------------------------------------------
  /// @custom:oz-upgrades-unsafe-allow constructor
  /// @dev    `entryPoint_` pins the ERC-4337 EntryPoint for the wallet's
  ///         lifetime and must be non-zero.
  constructor(
    string memory name_,
    address[] memory owners_,
    uint16 threshold_,
    bool isOnlyOwnerRequest_,
    address entryPoint_
  ) MyMultiSig(name_, owners_, threshold_) {
    _onlyOwnerRequest = isOnlyOwnerRequest_;
    // Floor of the inactivity window: `setOwnerSettings` only accepts a
    // window longer than this, and `setTransferInactiveOwnershipAfter`
    // never sets it below 7 days.
    _minimumTransferInactiveOwnershipAfter = 7 days;

    // The default sensitive-selector set lives in code — see
    // `_isDefaultSensitiveSelector`. Once `_timelockDelay` is non-zero,
    // every privileged admin call there must go through
    // `scheduleTransaction`. Owners can prune the set via
    // `setSensitiveSelector(sel, false)`.

    if (entryPoint_ == address(0)) revert InvalidOperation(0);
    ENTRY_POINT = IEntryPoint(entryPoint_);
  }

  // ---------------------------------------------------------------------------
  // v0.5.0 immutable + version override
  // ---------------------------------------------------------------------------

  /// @notice Pinned EntryPoint for ERC-4337 v0.7 operations. Frozen at
  ///         deploy time; the address is part of the wallet's on-chain
  ///         identity (the wallet won't accept a UserOp from any other
  ///         EntryPoint). The canonical EntryPoint v0.7 address is
  ///         `0x0000000071727De22E5E9d8BDe0dFeC0CEB6a7d7` and is the
  ///         same on every EVM chain.
  /// @custom:oz-upgrades-unsafe-allow state-variable-immutable
  IEntryPoint public immutable ENTRY_POINT;

  /// @dev `validUntil` of the `execTransaction` overload that takes no
  ///      deadline (`0` = never expires). An immutable rather than a literal
  ///      `0`: the compiler specializes a function for each call site that
  ///      passes it a literal, which would compile a second full copy of
  ///      `_execExtended` for that overload.
  /// @custom:oz-upgrades-unsafe-allow state-variable-immutable
  uint256 private immutable _NO_DEADLINE = 0;

  /// @notice Wallet version — same canonical value as the base wallet and
  ///         the factory, so the EIP-712 domain separator is shared; only
  ///         the typehash differs (a 7-field hash binds the `operation`
  ///         byte; the base wallet uses a 6-field hash).
  function version() public pure virtual override returns (string memory) {
    return '0.5.2';
  }

  // ---------------------------------------------------------------------------
  // v0.3.0 view / read functions
  // ---------------------------------------------------------------------------

  /// @notice Retrieves the `isOnlyOwnerRequest` flag set at construction (use for UI and other integrations).
  /// @dev INFORMATIONAL ONLY. Nothing in this contract reads the flag to allow or reject a call, so it is an
  ///      off-chain policy hint (an app or API may choose to honour it), NOT an on-chain access control. Do not
  ///      rely on it as a security control: on-chain, anyone holding enough valid owner votes can execute.
  /// @return The true if the contract only accepts owner requests, false otherwise.
  function allowOnlyOwnerRequest() public view virtual returns (bool) {
    return _onlyOwnerRequest;
  }

  /// @notice Retrieves the minimum amount of time after which the other owners can transfer the ownership to a new owner
  /// @return a uint256 representing the minimum amount of time after which the other owners can transfer the ownership to a new owner
  function minimumTransferInactiveOwnershipAfter() public view virtual returns (uint256) {
    return _minimumTransferInactiveOwnershipAfter;
  }

  /// @notice Retrieves owner settings
  /// @return a OwnerSettings struct
  function ownerSettings(address owner) public view virtual returns (OwnerSettings memory) {
    return _ownerSettings[owner];
  }

  /// @notice Retrieves if the nonce can no longer be executed: every nonce
  ///         below the current `nonce()` is consumed, and `markNonceAsUsed`
  ///         invalidates individual nonces at or above it.
  /// @return The true if the nonce has been used, false otherwise.
  function isNonceUsed(uint256 txnNonce) public view virtual returns (bool) {
    return txnNonce < nonce() || _noncesUsed[txnNonce];
  }

  /// @notice Disabled overload: this wallet binds the `operation` byte
  ///         into the EIP-712 payload, so `execTransaction` calls without
  ///         an `operation` argument always revert with
  ///         `RequiresOperationByte()`. Use one of the `operation`-carrying
  ///         overloads declared at the bottom of this contract.
  function execTransaction(
    address /* to */,
    uint256 /* value */,
    bytes memory /* data */,
    uint256 /* txnGas */,
    uint256 /* txnNonce */,
    uint256 /* validUntil */,
    bytes memory /* signatures */
  ) public payable virtual nonReentrant returns (bool /* success */) {
    revert RequiresOperationByte();
  }

  // ---------------------------------------------------------------------------
  // v0.3.0 overrides
  // ---------------------------------------------------------------------------

  /// @notice Bumps `lastAction` for the owner whenever their vote is recorded
  ///         against a transaction — whether via `approveHash`, an off-chain
  ///         ECDSA signature, or an EIP-1271 contract-owner vote. Without this
  ///         override, vote-driven activity would silently bypass the
  ///         inactivity tracking that `takeOverOwnership` relies on.
  function _recordOwnerApproval(address owner) internal virtual override {
    _ownerSettings[owner].lastAction = block.timestamp;
  }

  /// @notice Determines if the signature is valid (extended)
  /// @dev Rejects signatures bound to a nonce that has already been marked as used,
  ///      so `markNonceAsUsed` permanently invalidates any transaction whose
  ///      EIP-712 hash is keyed on that nonce and closes the replay window.
  function _validateSignature(
    address to,
    uint256 value,
    bytes memory data,
    uint256 txnGas,
    uint256 txnNonce,
    uint256 validUntil,
    bytes memory signatures
  ) internal virtual override returns (bool valid) {
    if (_noncesUsed[txnNonce]) revert NonceAlreadyUsed();
    return super._validateSignature(to, value, data, txnGas, txnNonce, validUntil, signatures);
  }

  /// @notice Adds an owner
  /// @param owner The address to be added as an owner.
  /// @dev This function can only be called inside a multisig transaction.
  function _addOwner(address owner) internal virtual override {
    _ownersOrDelegates[owner] = true;
    super._addOwner(owner);
  }

  /// @notice Removes an owner
  /// @param prevOwner The entry pointing at `owner` in the owners linked list.
  /// @param owner The owner to be removed.
  /// @dev This function can only be called inside a multisig transaction.
  ///      The owner's registered delegate (if any) is freed so the address
  ///      can be registered as a delegate again.
  function _removeOwner(address prevOwner, address owner) internal virtual override {
    _clearDelegate(owner);
    _ownersOrDelegates[owner] = false;
    super._removeOwner(prevOwner, owner);
  }

  /// @notice Replaces an owner with a new owner (internal)
  /// @param prevOwner The entry pointing at `oldOwner` in the owners linked list.
  /// @param oldOwner The owner to be replaced.
  /// @param newOwner The new owner.
  /// @dev This function can only be called inside a multisig transaction.
  ///      The old owner's registered delegate (if any) is freed so the
  ///      address can be registered as a delegate again. When the delegate
  ///      itself becomes the new owner (the `takeOverOwnership` path), it is
  ///      re-registered right after via `_ownersOrDelegates[newOwner]`.
  function _replaceOwner(address prevOwner, address oldOwner, address newOwner) internal virtual override {
    _clearDelegate(oldOwner);
    _ownersOrDelegates[oldOwner] = false;
    _ownersOrDelegates[newOwner] = true;
    super._replaceOwner(prevOwner, oldOwner, newOwner);
  }

  /// @dev Frees `owner`'s registered delegate: releases the delegate's
  ///      `_ownersOrDelegates` reservation and zeroes the settings pointer.
  ///      No-op when no delegate is registered.
  function _clearDelegate(address owner) private {
    address delegate = _ownerSettings[owner].delegate;
    if (delegate != address(0)) {
      _ownersOrDelegates[delegate] = false;
      _ownerSettings[owner].delegate = address(0);
    }
  }

  // ---------------------------------------------------------------------------
  // v0.3.0 mutators
  // ---------------------------------------------------------------------------

  function setOnlyOwnerRequest(bool isOnlyOwnerRequest) public virtual onlyThis {
    _onlyOwnerRequest = isOnlyOwnerRequest;
  }

  function setTransferInactiveOwnershipAfter(uint256 transferInactiveOwnershipAfter) public virtual onlyThis {
    if (transferInactiveOwnershipAfter < 7 days) revert TransferInactiveOwnershipTooShort();
    _minimumTransferInactiveOwnershipAfter = transferInactiveOwnershipAfter;
  }

  /// @dev The owner's previous delegate (if any) is freed first, so
  ///      re-pointing an owner at a new delegate — or refreshing the timeout
  ///      while keeping the same delegate — never leaves a stale
  ///      `_ownersOrDelegates` reservation behind.
  function setOwnerSettings(
    address owner,
    uint256 transferInactiveOwnershipAfter,
    address delegatee
  ) public virtual onlyThis {
    if (!isOwner(owner)) revert OwnerMustBeAnOwner();
    if (transferInactiveOwnershipAfter <= _minimumTransferInactiveOwnershipAfter)
      revert TransferInactiveOwnershipBelowMinimum();
    if (delegatee == address(0)) revert DelegateeCannotBeZero();
    _clearDelegate(owner);
    if (_ownersOrDelegates[delegatee]) revert DelegateeAlreadyOwnerOrDelegatee();
    _ownerSettings[owner] = OwnerSettings(block.timestamp, transferInactiveOwnershipAfter, delegatee);
    _ownersOrDelegates[delegatee] = true;
  }

  /// @notice Marks the calling owner as active by bumping their
  ///         `lastAction`, which restarts the inactivity window that
  ///         `takeOverOwnership` checks. Votes recorded on-chain
  ///         (`approveHash`, `execTransaction`, `scheduleTransaction`)
  ///         already bump it; an owner who only votes through ERC-4337
  ///         UserOps or EIP-1271 message signatures (both validated by
  ///         view code that cannot write) calls this to stay active.
  function heartbeat() external virtual {
    if (!isOwner(msg.sender)) revert OwnerIsNotAnOwner();
    _recordOwnerApproval(msg.sender);
  }

  /// @notice Lets an inactive owner's delegate take over that owner's seat.
  /// @param prevOwner The entry pointing at `owner` in the owners linked
  ///        list: the owner listed just before it (see `getOwners`), or
  ///        `address(0x1)` when `owner` is first in the list.
  /// @param owner The inactive owner whose seat is taken over.
  /// @dev Reverts with `InvalidPrevOwner` when `prevOwner` does not point
  ///      at `owner`. The delegate takes `owner`'s position in the list.
  function takeOverOwnership(address prevOwner, address owner) external virtual {
    if (!isOwner(owner)) revert OwnerIsNotAnOwner();
    OwnerSettings memory tempOwnerSettings = _ownerSettings[owner];
    if (tempOwnerSettings.delegate != msg.sender) revert SenderNotDelegatee();
    if (tempOwnerSettings.lastAction + tempOwnerSettings.transferInactiveOwnershipAfter >= block.timestamp)
      revert OwnerStillActive();
    _ownerSettings[msg.sender].lastAction = block.timestamp;
    _ownerSettings[msg.sender].delegate = address(0);
    // `_replaceOwner` clears the inactive owner's delegate slot (this
    // caller) and immediately re-registers the caller as an owner.
    _replaceOwner(prevOwner, owner, msg.sender);
  }

  /// @notice Permanently invalidates `nonce`: no transaction signed for it
  ///         can be executed or scheduled, and a transaction already
  ///         scheduled at it can no longer be executed. This is how a
  ///         pending request is cancelled on-chain. It only ever removes
  ///         the ability to act, so it is not in the default sensitive set
  ///         and takes effect immediately even when a timelock is on.
  /// @dev This function can only be called inside a multisig transaction.
  function markNonceAsUsed(uint256 nonce) public virtual onlyThis {
    _noncesUsed[nonce] = true;
  }

  // ---------------------------------------------------------------------------
  // v0.4.0 Feature 1 — Timelock / delay: views
  // ---------------------------------------------------------------------------

  function timelockDelay() public view virtual returns (uint256) {
    return _timelockDelay;
  }

  function sensitiveValueThreshold() public view virtual returns (uint256) {
    return _sensitiveValueThreshold;
  }

  function isSensitiveSelector(bytes4 sel) public view virtual returns (bool) {
    uint8 overridden = _sensitiveSelectorOverride[sel];
    if (overridden != 0) return overridden == 1;
    return _isDefaultSensitiveSelector(sel);
  }

  /// @dev The built-in default sensitive-selector set, kept in code so the
  ///      constructor doesn't pay one cold SSTORE per selector per
  ///      deployment. Every privileged admin selector of the wallet family
  ///      is listed — including the setters that weaken a protection
  ///      (guard, allowlist, allowance, and the sensitive-set itself), so
  ///      the timelock cannot be sidestepped by reconfiguring it — except
  ///      `markNonceAsUsed`, which only cancels and must be instant;
  ///      `setSensitiveSelector` overrides win over this default.
  function _isDefaultSensitiveSelector(bytes4 sel) internal pure virtual returns (bool) {
    return
      sel == bytes4(keccak256('addOwner(address)')) ||
      sel == bytes4(keccak256('removeOwner(address,address)')) ||
      sel == bytes4(keccak256('replaceOwner(address,address,address)')) ||
      sel == bytes4(keccak256('changeThreshold(uint16)')) ||
      sel == bytes4(keccak256('setTransferInactiveOwnershipAfter(uint256)')) ||
      sel == bytes4(keccak256('setOwnerSettings(address,uint256,address)')) ||
      sel == bytes4(keccak256('enableModule(address)')) ||
      sel == bytes4(keccak256('disableModule(address,address)')) ||
      sel == bytes4(keccak256('setTimelockDelay(uint256)')) ||
      sel == bytes4(keccak256('setSensitiveValueThreshold(uint256)')) ||
      sel == bytes4(keccak256('setSensitiveSelector(bytes4,bool)')) ||
      sel == bytes4(keccak256('setTokenSensitiveThreshold(address,uint256)')) ||
      sel == bytes4(keccak256('setGuard(address)')) ||
      sel == bytes4(keccak256('setStrictGuard(address)')) ||
      sel == bytes4(keccak256('setAllowedTarget(address,bool)')) ||
      sel == bytes4(keccak256('disableAllowlist()')) ||
      sel == bytes4(keccak256('setDailySpendingLimit(address,uint256)')) ||
      sel == bytes4(keccak256('setRequireTxSuccess(bool)'));
  }

  /// @notice Amount at or above which a fungible token call to `token`
  ///         is sensitive (see `setTokenSensitiveThreshold`).
  function tokenSensitiveThreshold(address token) public view virtual returns (uint256) {
    return _tokenSensitiveThreshold[token];
  }

  /// @notice Returns the unix timestamp a scheduled tx is ready to execute at.
  ///         `0` = not scheduled; `type(uint256).max` = already executed.
  function scheduledReadyAt(bytes32 txHash) public view virtual returns (uint256) {
    return _readyAt[txHash];
  }

  /// @notice Returns the `validUntil` recorded for a scheduled tx. Re-checked
  ///         by `executeScheduled` so the schedule window is bounded.
  function scheduledValidUntil(bytes32 txHash) public view virtual returns (uint256) {
    return _scheduledValidUntil[txHash];
  }

  // ---------------------------------------------------------------------------
  // v0.4.0 Feature 1 — Timelock: setters (`onlyThis`)
  // ---------------------------------------------------------------------------

  /// @notice Sets the per-call timelock delay. `setTimelockDelay` itself is
  ///         a sensitive selector (in the built-in default set), so
  ///         reducing the delay also goes through the slow path.
  function setTimelockDelay(uint256 delay) public virtual onlyThis {
    if (delay > type(uint88).max) revert DelayTooLong();
    _timelockDelay = uint88(delay);
    emit TimelockDelaySet(delay);
  }

  function setSensitiveValueThreshold(uint256 threshold) public virtual onlyThis {
    _sensitiveValueThreshold = threshold;
    emit SensitiveValueThresholdSet(threshold);
  }

  /// @notice Forces `sel` sensitive (`true`) or not sensitive (`false`).
  ///         On self-calls it overrides the built-in admin set. On calls
  ///         to any other contract it overrides the built-in token and
  ///         module rules (see `_isSensitive`): `true` makes `sel`
  ///         sensitive on every target, `false` exempts it.
  function setSensitiveSelector(bytes4 sel, bool isSensitive) public virtual onlyThis {
    _sensitiveSelectorOverride[sel] = isSensitive ? 1 : 2;
    emit SensitiveSelectorSet(sel, isSensitive);
  }

  /// @notice Sets the amount at or above which a fungible token call to
  ///         `token` is sensitive; smaller amounts execute directly. `0`
  ///         makes every amount sensitive. The amount is the last
  ///         `uint256` argument of the call, which for an ERC-721
  ///         `transferFrom` is the token id — leave the threshold at `0`
  ///         for NFT collections.
  function setTokenSensitiveThreshold(address token, uint256 threshold) public virtual onlyThis {
    _tokenSensitiveThreshold[token] = threshold;
    emit TokenSensitiveThresholdSet(token, threshold);
  }

  // ---------------------------------------------------------------------------
  // v0.4.0 Feature 1 — Timelock: schedule / execute / cancel
  // ---------------------------------------------------------------------------

  /// @notice Schedules a sensitive transaction. Reverts if the timelock
  ///         feature is disabled, the tx is already scheduled, the bound
  ///         signatures fail to validate, or the payload isn't sensitive.
  ///         Bumps `_txnNonce` once the signatures validate — scheduling
  ///         consumes the nonce exactly like a direct `execTransaction`, so
  ///         no parallel transaction can be signed at the same nonce while
  ///         the schedule waits out its delay. `txnNonce` must equal the
  ///         wallet's current `nonce()` (reverts with
  ///         `ScheduleNonceNotCurrent` otherwise).
  function scheduleTransaction(
    address to,
    uint256 value,
    bytes memory data,
    uint256 txnGas,
    uint256 txnNonce,
    uint256 validUntil,
    bytes memory signatures
  ) public payable virtual nonReentrant returns (bytes32 txHash) {
    if (_timelockDelay == 0) revert ZeroDelayForSensitive();
    // Scheduling consumes the wallet nonce, so only the current nonce is
    // accepted — a custom (future or past) nonce would desynchronize the
    // signed hash from the nonce actually consumed.
    if (txnNonce != nonce()) revert ScheduleNonceNotCurrent(txnNonce, nonce());
    // Extended wallets sign over the 7-field typehash, so the
    // timelock-ready hash must match it. operation is locked to 0 here:
    // timelock only applies to admin calls (CALL, not DELEGATECALL).
    txHash = generateHashOp(to, value, data, txnGas, txnNonce, validUntil, 0);
    if (_readyAt[txHash] != 0) revert AlreadyScheduled(txHash);
    if (validUntil != 0 && block.timestamp > validUntil) revert SignatureExpired();
    // Use the mutating validator (records per-`(nonce, owner)`
    // slot via `_recordVote`) so schedules consume the same vote slot
    // a direct `execTransaction` would, blocking replays.
    if (!_validateSignatureOp(txHash, txnNonce, validUntil, signatures)) revert InvalidSignatures();
    if (!_isSensitive(to, value, data)) revert NotSensitive();
    _bumpNonce();
    uint256 readyAt = block.timestamp + _timelockDelay;
    // `_readyAt == 0` is the "not scheduled" sentinel — bump to `1` to avoid it.
    if (readyAt == 0) readyAt = 1;
    _readyAt[txHash] = readyAt;
    _scheduledValidUntil[txHash] = validUntil;
    emit TransactionScheduled(txHash, readyAt, msg.sender);
  }

  /// @notice Executes a previously-scheduled sensitive transaction. Reverts
  ///         if the tx was never scheduled, the delay window hasn't elapsed,
  ///         or the original `validUntil` window has closed. Signatures were
  ///         fully validated (and their `(nonce, owner)` slots consumed) at
  ///         `scheduleTransaction` time, so none are taken here — anyone may
  ///         trigger execution once the delay elapses, matching the
  ///         relayer-friendly model of `execTransaction`.
  /// @dev    Self-contained — deliberately does NOT delegate to the
  ///         orchestrator (which would re-block the sensitive call) or to
  ///         `super._execTransaction` (which would re-read the (nonce, owner)
  ///         anti-replay slots consumed at schedule time, counting zero
  ///         votes). The nonce was already bumped at schedule time, so it is
  ///         NOT bumped again here.
  function executeScheduled(
    address to,
    uint256 value,
    bytes memory data,
    uint256 txnGas,
    uint256 txnNonce,
    uint256 validUntil
  ) public payable virtual nonReentrant returns (bool success) {
    bytes32 txHash = generateHashOp(to, value, data, txnGas, txnNonce, validUntil, 0);
    uint256 ready = _readyAt[txHash];
    if (ready == 0 || ready == type(uint256).max) revert NotScheduled(txHash);
    if (block.timestamp < ready) revert TimelockNotReady(txHash, ready, block.timestamp);
    uint256 scheduledUntil = _scheduledValidUntil[txHash];
    if (scheduledUntil != 0 && block.timestamp > scheduledUntil)
      revert ScheduleExpired(txHash, scheduledUntil);
    // Mark executed BEFORE the inner call so a partial revert (rolled-back
    // storage) still blocks replays.
    _readyAt[txHash] = type(uint256).max;
    _preExecChecksGuard(to, value, data);
    // Honored if `markNonceAsUsed(nonce)` was called between schedule and
    // execute (e.g., to invalidate a pending admin call).
    if (_noncesUsed[txnNonce]) revert NonceAlreadyUsed();

    bytes32 slot = _SCHEDULED_EXEC_SLOT;
    assembly {
      tstore(slot, 1)
    }
    success = _runLoggedCall(to, value, data, txnGas, txnNonce, txHash);
    assembly {
      tstore(slot, 0)
    }
    emit ScheduledTransactionExecuted(txHash, msg.sender);
  }


  /// @notice Cancels a scheduled transaction by its EIP-712 hash — the value
  ///         returned by `scheduleTransaction` and indexed in
  ///         `TransactionScheduled`. Requires threshold consensus
  ///         (`onlyThis`), same as every other admin action.
  function cancelScheduled(bytes32 txHash) public virtual onlyThis {
    if (_readyAt[txHash] == 0) revert NotScheduled(txHash);
    delete _readyAt[txHash];
    delete _scheduledValidUntil[txHash];
    emit ScheduledTransactionCancelled(txHash, msg.sender);
  }

  // ---------------------------------------------------------------------------
  // v0.4.0 Feature 2 — Guard / allowlist: views + setters
  // ---------------------------------------------------------------------------

  function guard() public view virtual returns (address) {
    return _guard;
  }

  function allowedTargets(address target) public view virtual returns (bool) {
    return _allowedTargets[target];
  }

  /// @notice Whether the built-in allowlist is currently enforced. Flipped on
  ///         by `setAllowedTarget(target, true)` and off by `disableAllowlist`.
  ///         Calls to the wallet itself are never gated by the allowlist.
  function allowedTargetsEnabled() public view virtual returns (bool) {
    return _allowedTargetsEnabled;
  }

  /// @notice Whether the guard runs in strict mode: a reverting
  ///         `checkAfterExecution` reverts the whole transaction with
  ///         `GuardReverted`. Off by default, where the failure is only
  ///         logged via `PostExecutionGuardFailed`.
  function strictGuard() public view virtual returns (bool) {
    return _strictGuard;
  }

  /// @notice Sets the guard in the default mode (post-execution failures
  ///         are logged, never reverted) and leaves strict mode.
  ///         `setGuard(address(0))` removes the guard and needs nothing
  ///         from it: the call skips `checkTransaction` (see
  ///         `_preExecChecksGuard`) and the post-execution hook only runs
  ///         while a guard is set, so a guard that always reverts can
  ///         always be removed, in strict mode too.
  function setGuard(address guard_) public virtual onlyThis {
    _setGuard(guard_, false);
  }

  /// @notice Sets `guard_` in strict mode: a reverting `checkAfterExecution`
  ///         reverts the whole transaction, so the guard can enforce
  ///         post-conditions. Unlike `setGuard`, the current guard's
  ///         `checkTransaction` still runs on this call.
  function setStrictGuard(address guard_) public virtual onlyThis {
    if (guard_ == address(0)) revert GuardIsZeroAddress();
    _setGuard(guard_, true);
  }

  function _setGuard(address guard_, bool strict) private {
    _guard = guard_;
    _strictGuard = strict;
    emit GuardSet(guard_);
    emit GuardStrictModeSet(strict);
  }

  function setAllowedTarget(address target, bool allowed) public virtual onlyThis {
    if (target == address(0)) revert TargetIsZeroAddress();
    _allowedTargets[target] = allowed;
    if (allowed) _allowedTargetsEnabled = true;
    emit AllowedTargetSet(target, allowed);
  }

  /// @notice Turn off the built-in allowlist. Existing entries are preserved
  ///         so a subsequent `setAllowedTarget(target, true)` re-enables
  ///         without rebuilding the list.
  function disableAllowlist() public virtual onlyThis {
    _allowedTargetsEnabled = false;
    emit AllowlistDisabled();
  }

  // ---------------------------------------------------------------------------
  // v0.4.0 Feature 3 — Allowance: views + setters + entry point
  // ---------------------------------------------------------------------------

  function dailySpendingLimit(address owner) public view virtual returns (uint256) {
    return _dailyLimitPerOwner[owner];
  }

  /// @notice Remaining wei the owner can spend via
  ///         `execTransactionWithSpendingAllowance` before the next 24h rollover.
  function spendingLimitRemaining(address owner) public view virtual returns (uint256) {
    uint256 cap = _dailyLimitPerOwner[owner];
    if (cap == 0) return 0;
    uint256 spent = _dailySpentByOwner[owner];
    uint256 lastReset = _lastPeriodResetByOwner[owner];
    if (lastReset == 0) return cap;
    if (block.timestamp >= lastReset + 1 days) return cap;
    return cap > spent ? cap - spent : 0;
  }

  /// @notice Sets `owner`'s daily allowance cap. Setting the cap to `0`
  ///         removes the owner's allowance; the `_dailyLimitsEnabled` flag
  ///         tracks whether ANY owner still has a non-zero cap, so clearing
  ///         the last one turns the feature bit off again.
  function setDailySpendingLimit(address owner, uint256 limitWei) public virtual onlyThis {
    uint256 previousLimit = _dailyLimitPerOwner[owner];
    _dailyLimitPerOwner[owner] = limitWei;
    if (previousLimit == 0 && limitWei > 0) ++_dailyLimitOwnerCount;
    else if (previousLimit > 0 && limitWei == 0) --_dailyLimitOwnerCount;
    _dailyLimitsEnabled = _dailyLimitOwnerCount > 0;
    emit DailySpendingLimitSet(owner, limitWei);
  }

  /// @notice Dedicated nonce consumed by `execTransactionWithSpendingAllowance`.
  ///         Independent from `nonce()`: allowance spends never invalidate
  ///         pending threshold-signed transactions.
  function allowanceNonce() public view virtual returns (uint96) {
    return _allowanceNonce;
  }

  /// @dev EIP-712 typed-data hash for the allowance path. Uses its own
  ///      `AllowanceTransaction` typehash and the dedicated
  ///      `allowanceNonce()`, so an allowance signature can never be
  ///      replayed against `execTransaction` (or vice versa). Off-chain
  ///      signers build the same digest with standard EIP-712 tooling
  ///      (type `AllowanceTransaction`, the wallet's domain separator).
  function _generateAllowanceHash(
    address to,
    uint256 value,
    bytes memory data,
    uint256 txnGas,
    uint256 txnNonce,
    uint256 validUntil
  ) internal view virtual returns (bytes32) {
    return
      _hashTypedDataV4(
        keccak256(abi.encode(_ALLOWANCE_TYPEHASH, to, value, keccak256(data), txnGas, txnNonce, validUntil))
      );
  }

  /// @notice Single-signer allowance path for plain native-coin transfers.
  ///         Accepts ONE 65-byte ECDSA sig that must recover to
  ///         `msg.sender` — who must be a current owner with a non-zero
  ///         `_dailyLimitPerOwner`. The recovered signer's daily cap is
  ///         charged by `value`; failed inner calls do NOT burn the cap.
  ///         `data` must be empty (`AllowanceDataNotAllowed`), so the path
  ///         can never move ERC-20 / ERC-721 / ERC-1155 balances, grant
  ///         approvals or make arbitrary calls; `to` may not be the wallet,
  ///         an enabled module or the EntryPoint.
  /// @dev    Signed over the dedicated `AllowanceTransaction` typehash bound
  ///         to `(to, value, data, gas, nonce = allowanceNonce(),
  ///         validUntil)`. Bumps `_allowanceNonce` once the signature
  ///         validates, so each signature is single-use — including when the
  ///         inner call fails silently — while the wallet's main `nonce()`
  ///         (and any pending threshold-signed transaction) is untouched.
  ///         A payload-carrying inner revert rolls the whole call (and the
  ///         bump) back, matching `execTransaction`'s failure policy.
  ///         Runs the full pre-exec gates: a spend at or above
  ///         `sensitiveValueThreshold` must go through the timelock like any
  ///         other transaction, and self-calls are rejected outright so the
  ///         single-signer path can never reach the `onlyThis` admin surface.
  function execTransactionWithSpendingAllowance(
    address to,
    uint256 value,
    bytes memory data,
    uint256 txnGas,
    uint256 validUntil,
    bytes memory signatures
  ) public payable virtual nonReentrant returns (bool success) {
    if (signatures.length != 65) revert AllowanceRequiresSingleSigner();
    if (to == address(this)) revert AllowanceSelfCallNotAllowed();
    if (data.length != 0) revert AllowanceDataNotAllowed();
    if (_isModule[to] || to == address(ENTRY_POINT)) revert AllowanceTargetNotAllowed(to);
    if (validUntil != 0 && block.timestamp > validUntil) revert SignatureExpired();
    uint96 currentNonce = _allowanceNonce;
    bytes32 txHash = _generateAllowanceHash(to, value, data, txnGas, currentNonce, validUntil);
    address recovered = _recoverSigner(signatures, txHash);
    if (recovered != msg.sender || !isOwner(recovered)) revert AllowanceRequiresSingleSigner();
    // The hash is bound to `currentNonce`, so bumping the allowance nonce
    // consumes the signature. Mirrors `_execTransaction`: the bump happens
    // right after signature validation, whether or not the inner call
    // succeeds.
    ++_allowanceNonce;
    uint256 cap = _dailyLimitPerOwner[recovered];
    if (cap == 0) revert AllowanceLimitNotSet(recovered);
    _rolloverIfNeeded(recovered);
    uint256 spent = _dailySpentByOwner[recovered];
    // Saturate at zero: the cap may have been lowered below `spent`.
    uint256 remaining = cap > spent ? cap - spent : 0;
    if (value > remaining) revert DailySpendingLimitExceeded(recovered, value, remaining);

    _preExecChecks(to, value, data);

    success = _runLoggedCall(to, value, data, txnGas, currentNonce, txHash);
    // Commit-on-success: failed inner calls don't burn the cap.
    if (success) _dailySpentByOwner[recovered] += value;
  }

  /// @dev Shared tail for the timelock (`executeScheduled`) and allowance
  ///      paths: run the inner call via the base `_rawCall`, then apply the
  ///      wallet-wide failure policy (see `_execTransaction`): a
  ///      payload-carrying revert bubbles up and rolls the whole call back,
  ///      an empty failure reverts `TxSuccessRequired` when
  ///      `requireTxSuccess()` is on and otherwise emits `TxFailure`
  ///      (+ the post-exec guard hook on success). `txHash` is
  ///      the EIP-712 hash the transaction was signed over, forwarded to the
  ///      post-exec guard.
  function _runLoggedCall(
    address to,
    uint256 value,
    bytes memory data,
    uint256 txnGas,
    uint256 txnNonce,
    bytes32 txHash
  ) internal returns (bool success) {
    // Reverts (rolling back the executed mark / allowance nonce) when the
    // caller left too little gas, instead of letting the call starve.
    _requireGas(txnGas);
    bytes memory returnData;
    (success, returnData) = _rawCall(txnGas, to, value, data);
    if (success) {
      emit TransactionExecuted(msg.sender, to, value, data, txnGas, txnNonce);
      _postExecChecks(txHash);
    } else if (returnData.length > 0) {
      _revertWith(returnData);
    } else if (requireTxSuccess()) {
      revert TxSuccessRequired();
    } else {
      emit TxFailure(msg.sender, to, value, data, txnGas, txnNonce, returnData);
    }
  }

  // ---------------------------------------------------------------------------
  // v0.4.0 Feature 4 — Modules: views + setters + entry point
  // ---------------------------------------------------------------------------

  function modulesHead() public view virtual returns (address) {
    return _modulesHead;
  }

  function isModule(address module) public view virtual returns (bool) {
    return _isModule[module];
  }

  function moduleNext(address module) public view virtual returns (address) {
    return _modulesNext[module];
  }

  /// @notice Returns enabled modules in registration order (most-recent first).
  function getModules() public view virtual returns (address[] memory modules) {
    uint256 count;
    address cursor = _modulesHead;
    while (cursor != address(0)) {
      unchecked {
        ++count;
      }
      cursor = _modulesNext[cursor];
    }
    modules = new address[](count);
    cursor = _modulesHead;
    for (uint256 i; cursor != address(0); ) {
      modules[i] = cursor;
      cursor = _modulesNext[cursor];
      unchecked {
        ++i;
      }
    }
  }

  /// @notice Inserts `module` at the head of the linked list. Reverts on zero
  ///         address or duplicate registration.
  function enableModule(address module) public virtual onlyThis {
    if (module == address(0)) revert ModuleIsZeroAddress();
    if (_isModule[module]) revert ModuleAlreadyEnabled(module);
    _isModule[module] = true;
    _modulesNext[module] = _modulesHead;
    _modulesHead = module;
    emit ModuleEnabled(module);
  }

  /// @notice Removes `module` from the linked list. Safe's pattern requires
  ///         `prevModule` to be the immediate predecessor in the chain. To
  ///         remove the head, pass `prevModule = address(0)`.
  function disableModule(address prevModule, address module) public virtual onlyThis {
    if (module == address(0)) revert ModuleIsZeroAddress();
    if (!_isModule[module]) revert ModuleNotFound(module);
    if (_modulesHead == module) {
      // Strict head removal: only `prevModule == address(0)` is accepted.
      if (prevModule != address(0)) revert ModulePrevMismatch(prevModule, module);
      _modulesHead = _modulesNext[module];
    } else {
      if (prevModule == address(0) || _modulesNext[prevModule] != module)
        revert ModulePrevMismatch(prevModule, module);
      _modulesNext[prevModule] = _modulesNext[module];
    }
    delete _modulesNext[module];
    _isModule[module] = false;
    emit ModuleDisabled(module);
  }

  /// @notice Module-driven entry point. Bypasses signature threshold (modules
  ///         are operational plugins); guard + allowlist still apply, and the
  ///         wallet-wide reentrancy guard blocks the inner call (or a
  ///         misbehaving module) from reentering this entry point. A module
  ///         can never rewrite the wallet's own storage: only CALL is
  ///         accepted (`InvalidModuleOperation` otherwise), and a call to the
  ///         wallet itself reverts `ModuleSelfCallNotAllowed`, so owners,
  ///         threshold, guard, allowlist, timelock and the module list stay
  ///         behind the owner quorum and the timelock.
  /// @param operation Must be 0 (CALL).
  /// @dev    Does NOT bump `_txnNonce` — pending owner-signed transactions
  ///         remain valid after a module action. Failure policy mirrors
  ///         `execTransaction`: an inner failure WITH revert data bubbles its
  ///         payload and reverts; a failure WITHOUT revert data reverts
  ///         `TxSuccessRequired` when `requireTxSuccess()` is on, otherwise
  ///         returns `success = false` and emits `ModuleTransactionExecuted`.
  function execTransactionFromModule(
    address to,
    uint256 value,
    bytes memory data,
    uint256 operation
  ) public payable virtual nonReentrant returns (bool success) {
    if (!_isModule[msg.sender]) revert NotAModule(msg.sender);
    if (operation != 0) revert InvalidModuleOperation(operation);
    if (to == address(this)) revert ModuleSelfCallNotAllowed();

    // Modules bypass the timelock reverse-route but still answer to guard + allowlist.
    _preExecChecksGuard(to, value, data);

    bytes memory returnData;
    (success, returnData) = _rawCall(gasleft(), to, value, data);

    if (success) {
      _guardAfterRawExecution(to, value, data, 0);
    } else if (returnData.length > 0) {
      _revertWith(returnData);
    } else if (requireTxSuccess()) {
      revert TxSuccessRequired();
    }

    emit ModuleTransactionExecuted(msg.sender, to, value, data, 0, success);
  }

  // ---------------------------------------------------------------------------
  // v0.4.0 — _execTransaction orchestrator + per-feature pre/post hooks
  // ---------------------------------------------------------------------------

  /// @notice Orchestrator override: pre-checks → base path → post-check.
  ///         The post-check receives the base wallet's 6-field EIP-712 hash —
  ///         the exact hash the owners signed — so guards can correlate
  ///         `checkTransaction` and `checkAfterExecution` by hash. On this
  ///         wallet the base entry points all revert `RequiresOperationByte`,
  ///         so this override only guards subclasses that re-enable them.
  function _execTransaction(
    address to,
    uint256 value,
    bytes memory data,
    uint256 txnGas,
    uint256 txnNonce,
    uint256 validUntil,
    bytes memory signatures
  ) internal virtual override returns (bool success) {
    _preExecChecks(to, value, data);
    success = super._execTransaction(to, value, data, txnGas, txnNonce, validUntil, signatures);
    if (success) _postExecChecks(generateHash(to, value, data, txnGas, txnNonce, validUntil));
  }

  /// @dev Pre-execution checks: timelock reverse-route + guard + allowlist.
  ///      Each gate fails fast (no state change) so a violation is atomic
  ///      with the EVM-level revert.
  function _preExecChecks(address to, uint256 value, bytes memory data) internal virtual {
    _preExecChecksTimelock(to, value, data);
    _preExecChecksGuard(to, value, data);
  }

  /// @dev Timelock reverse-route. Sensitive calls must go through
  ///      `scheduleTransaction` instead. Skipped only for the inner calls
  ///      of a batch that `executeScheduled` is running (the wallet calling
  ///      itself while the scheduled-exec flag is set): that batch was
  ///      scheduled as a whole and has already waited out its delay.
  function _preExecChecksTimelock(address to, uint256 value, bytes memory data) internal virtual {
    if (_timelockDelay == 0) return;
    if (msg.sender == address(this)) {
      bytes32 slot = _SCHEDULED_EXEC_SLOT;
      uint256 scheduled;
      assembly {
        scheduled := tload(slot)
      }
      if (scheduled != 0) return;
    }
    if (_isSensitive(to, value, data)) revert SensitiveCallRequiresDelay(to, _selectorOf(data), value);
  }

  /// @dev Guard + built-in allowlist, run on every exec path (`_execExtended`,
  ///      `executeScheduled`, the allowance path, `execute`, batch inner
  ///      calls and `execTransactionFromModule`). Guard reverts are wrapped
  ///      as `GuardReverted(guard, reason)`. The `setGuard` self-call skips
  ///      `guard.checkTransaction`: it is the recovery path for a guard that
  ///      always reverts (buggy, self-destructed, paused or malicious), so it
  ///      must not depend on the guard it replaces. It stays behind the owner
  ///      quorum, the timelock (when a delay is set) and the allowlist. The
  ///      module path never reaches that skip: `execTransactionFromModule`
  ///      rejects every call to the wallet itself before this check, so the
  ///      guard sees every module call.
  function _preExecChecksGuard(address to, uint256 value, bytes memory data) internal virtual {
    address guardContract = _guard;
    if (guardContract != address(0) && !(to == address(this) && _selectorOf(data) == this.setGuard.selector)) {
      try ITransactionGuard(guardContract).checkTransaction(to, value, data) {} catch (bytes memory reason) {
        revert GuardReverted(guardContract, reason);
      }
    }
    if (_allowedTargetsEnabled && to != address(this) && !_allowedTargets[to]) revert TargetNotAllowed(to);
  }

  /// @dev Post-execution hook: a guard failure is logged, or reverts the
  ///      transaction in strict mode (see `_guardCheckAfterExecution`).
  ///      `txHash` is the EIP-712 hash the executed transaction was signed
  ///      over (the 7-field op hash on the extended path, the 6-field base
  ///      hash on the base path, the allowance hash on the allowance path),
  ///      so guards see the same hash before and after execution.
  function _postExecChecks(bytes32 txHash) internal virtual {
    address guardContract = _guard;
    if (guardContract != address(0)) {
      _guardCheckAfterExecution(guardContract, txHash);
    }
  }

  /// @dev Shared `checkAfterExecution` call: a guard revert reverts the
  ///      whole transaction with `GuardReverted` in strict mode, and is
  ///      otherwise logged via `PostExecutionGuardFailed`.
  function _guardCheckAfterExecution(address guardContract, bytes32 txHash) internal {
    try ITransactionGuard(guardContract).checkAfterExecution(txHash, true) {} catch (bytes memory reason) {
      if (_strictGuard) revert GuardReverted(guardContract, reason);
      emit PostExecutionGuardFailed(guardContract, reason);
    }
  }

  /// @dev Post-execution guard hook for the module and ERC-4337 `execute`
  ///      paths, which have no EIP-712 hash: the guard receives an ad-hoc
  ///      digest of `(sender, to, value, data, operation, block.number)`.
  function _guardAfterRawExecution(address to, uint256 value, bytes memory data, uint256 operation) internal {
    address guardContract = _guard;
    if (guardContract != address(0)) {
      _guardCheckAfterExecution(guardContract, keccak256(abi.encode(msg.sender, to, value, data, operation, block.number)));
    }
  }

  // ---------------------------------------------------------------------------
  // v0.4.0 — per-inner-call gate for multiRequest / multiRequestStrict
  // ---------------------------------------------------------------------------

  /// @notice Runs the pre-exec gates (timelock reverse-route, guard,
  ///         allowlist) before every inner call of the base `multiRequest` /
  ///         `multiRequestStrict` loops. The base calls this hook per item,
  ///         so the batch loops themselves live only in `MyMultiSig.sol`.
  function _beforeInnerCall(address to, uint256 value, bytes memory data) internal virtual override {
    _preExecChecks(to, value, data);
  }

  // ---------------------------------------------------------------------------
  // v0.4.0 — informational bitmask and helpers
  // ---------------------------------------------------------------------------

  /// @notice Bitmask of which advanced features are currently active
  ///         (informational):
  ///           0x01 — Timelock delay > 0
  ///           0x02 — Guard is set
  ///           0x04 — Allowlist enabled
  ///           0x08 — A daily allowance cap is set for some owner
  ///           0x10 — At least one module is enabled
  function advancedFeaturesEnabled() public view virtual returns (uint8 mask) {
    if (_timelockDelay > 0) mask |= 0x01;
    if (_guard != address(0)) mask |= 0x02;
    if (_allowedTargetsEnabled) mask |= 0x04;
    if (_dailyLimitsEnabled) mask |= 0x08;
    if (_modulesHead != address(0)) mask |= 0x10;
  }

  // ---------------------------------------------------------------------------
  // Internal helpers (Feature 1 / 3 / 4)
  // ---------------------------------------------------------------------------

    /// @dev First 4 bytes of `data`, or `bytes4(0)` for short calldata (which
  ///      can't match any sensitive selector anyway).
  function _selectorOf(bytes memory data) internal pure returns (bytes4) {
    if (data.length < 4) return bytes4(0);
    return bytes4(data);
  }

  /// @dev True iff the call `(to, value, data)` is sensitive:
  ///      - `value` meets the configured wei threshold; or
  ///      - a self-call at a sensitive selector (`isSensitiveSelector`), or
  ///        a self-call to `multiRequest` / `multiRequestStrict` whose inner
  ///        calls are sensitive one by one or whose summed value meets the
  ///        wei threshold; or
  ///      - a call to another contract at a selector forced sensitive by
  ///        `setSensitiveSelector(sel, true)`, unless forced not sensitive,
  ///        and otherwise one that moves or grants tokens: ERC-20
  ///        `transfer` / `transferFrom` / `approve` / `increaseAllowance`
  ///        at or above `tokenSensitiveThreshold(to)` — an `approve` of `0`
  ///        is still sensitive at the default threshold `0`, since ERC-721
  ///        shares the `approve` selector and `0` is a valid token id —
  ///        ERC-721 / ERC-1155
  ///        `safeTransferFrom` / `safeBatchTransferFrom`, and
  ///        `setApprovalForAll(operator, true)`; or any call to an enabled
  ///        module (configuring it, e.g. granting a session key, hands out
  ///        power that bypasses the threshold) except `revokeSessionKey`.
  function _isSensitive(address to, uint256 value, bytes memory data) internal view returns (bool) {
    uint256 valueCap = _sensitiveValueThreshold;
    if (valueCap > 0 && value >= valueCap) return true;
    bytes4 sel = _selectorOf(data);
    if (to == address(this)) {
      if (sel != this.multiRequest.selector && sel != this.multiRequestStrict.selector) return isSensitiveSelector(sel);
      (address[] memory tos, uint256[] memory values, bytes[] memory datas) = _decodeBatch(data);
      uint256 total;
      for (uint256 i; i < tos.length; ++i) {
        if (_isSensitive(tos[i], values[i], datas[i])) return true;
        total += values[i];
      }
      return valueCap > 0 && total >= valueCap;
    }
    uint8 overridden = _sensitiveSelectorOverride[sel];
    if (overridden != 0) return overridden == 1;
    if (_isModule[to]) return sel != bytes4(keccak256('revokeSessionKey(address,address)'));
    // ERC-20 `transfer` / `approve` / `increaseAllowance`: amount is word 1.
    if (sel == 0xa9059cbb || sel == 0x095ea7b3 || sel == 0x39509351) {
      return _wordAt(data, 1) >= _tokenSensitiveThreshold[to];
    }
    // `transferFrom` (ERC-20 amount / ERC-721 token id is word 2).
    if (sel == 0x23b872dd) return _wordAt(data, 2) >= _tokenSensitiveThreshold[to];
    // `setApprovalForAll(operator, approved)`: granting only.
    if (sel == 0xa22cb465) return _wordAt(data, 1) != 0;
    // ERC-721 `safeTransferFrom` (both overloads), ERC-1155
    // `safeTransferFrom` / `safeBatchTransferFrom`.
    return sel == 0x42842e0e || sel == 0xb88d4fde || sel == 0xf242432a || sel == 0x2eb2c2d6;
  }

  /// @dev The `index`-th 32-byte argument word after the selector, or `0`
  ///      when `data` is too short to hold it.
  function _wordAt(bytes memory data, uint256 index) internal pure returns (uint256 word) {
    if (data.length < 36 + index * 32) return 0;
    assembly {
      word := mload(add(data, add(36, mul(index, 32))))
    }
  }

  /// @dev Decodes the `(to, value, data)` arrays of a `multiRequest` /
  ///      `multiRequestStrict` call. The arguments are decoded in place by
  ///      pointing a temporary `bytes` header 4 bytes into `data`; the
  ///      overwritten word is restored before returning.
  function _decodeBatch(
    bytes memory data
  ) internal pure returns (address[] memory tos, uint256[] memory values, bytes[] memory datas) {
    bytes memory args;
    uint256 saved;
    assembly {
      args := add(data, 4)
      saved := mload(args)
      mstore(args, sub(mload(data), 4))
    }
    (tos, values, datas, ) = abi.decode(args, (address[], uint256[], bytes[], uint256[]));
    assembly {
      mstore(args, saved)
    }
    if (values.length != tos.length || datas.length != tos.length) revert ArrayLengthMismatch();
  }

  /// @dev ECDSA recovery for the allowance path. Mirrors the ECDSA branch
  ///      of `_validateVote`: OZ `ECDSA.tryRecover` enforces canonical
  ///      low-`s` values and `v ∈ {27, 28}`. Returns `address(0)` on
  ///      malformed or malleated input; the caller verifies against
  ///      `msg.sender` and owners.
  function _recoverSigner(bytes memory sig, bytes32 txHash) internal pure virtual returns (address) {
    (address recovered, ECDSA.RecoverError err, ) = ECDSA.tryRecover(txHash, sig);
    return err == ECDSA.RecoverError.NoError ? recovered : address(0);
  }

  /// @dev Day rollover: if no reset yet, or last reset is older than 24h,
  ///      zero the spend and record a fresh anchor.
  function _rolloverIfNeeded(address owner) internal {
    uint256 lastReset = _lastPeriodResetByOwner[owner];
    if (lastReset == 0 || block.timestamp >= lastReset + 1 days) {
      _dailySpentByOwner[owner] = 0;
      _lastPeriodResetByOwner[owner] = block.timestamp;
    }
  }

  // ---------------------------------------------------------------------------
  // v0.5.0 — `operation` byte on execTransaction + ERC-4337 v0.7
  // ---------------------------------------------------------------------------

  /// @notice EIP-712 typehash for the 7-field payload (binds `operation`).
  bytes32 private constant _TRANSACTION_TYPEHASH_OP =
    keccak256(
      'Transaction(address to,uint256 value,bytes data,uint256 gas,uint96 nonce,uint256 validUntil,uint8 operation)'
    );

  /// @notice EIP-712 typehash for the single-signer allowance payload. A
  ///         distinct type name (`AllowanceTransaction`) plus the dedicated
  ///         `allowanceNonce()` domain-separates allowance signatures from
  ///         threshold `Transaction` signatures.
  bytes32 private constant _ALLOWANCE_TYPEHASH =
    keccak256('AllowanceTransaction(address to,uint256 value,bytes data,uint256 gas,uint96 nonce,uint256 validUntil)');

  /// @notice ERC-4337 v0.7 `validationData` magic values.
  uint256 private constant _SIG_VALIDATION_SUCCESS = 0;
  uint256 private constant _SIG_VALIDATION_FAILED = 1;

  /// @notice Operation-carrying twins of the base `TransactionExecuted` /
  ///         `TxFailure` events. The base events fire alongside these so
  ///         indexers that only know the base surface keep working; the
  ///         `operation` field lets off-chain consumers distinguish CALL
  ///         from DELEGATECALL.
  event TransactionExecutedOp(
    address indexed sender,
    address indexed to,
    uint256 indexed value,
    bytes data,
    uint256 txnGas,
    uint256 txnNonce,
    uint8 operation
  );
  event TxFailureOp(
    address indexed sender,
    address indexed to,
    uint256 indexed value,
    bytes data,
    uint256 txnGas,
    uint256 txnNonce,
    uint8 operation,
    bytes reason
  );

  // --------- execTransaction overloads with operation byte ---------

  function execTransaction(
    address to,
    uint256 value,
    bytes memory data,
    uint256 txnGas,
    uint8 operation,
    bytes memory signatures
  ) public payable virtual nonReentrant returns (bool success) {
    success = _execExtended(to, value, data, txnGas, nonce(), _NO_DEADLINE, operation, signatures);
    _emitEndOfLifeIfNear();
  }

  function execTransaction(
    address to,
    uint256 value,
    bytes memory data,
    uint256 txnGas,
    uint256 validUntil,
    uint8 operation,
    bytes memory signatures
  ) public payable virtual nonReentrant returns (bool success) {
    success = _execExtended(to, value, data, txnGas, nonce(), validUntil, operation, signatures);
    _emitEndOfLifeIfNear();
  }

  /// @notice Executes a transaction signed for an explicit `txnNonce`.
  ///         `txnNonce` may be the current `nonce()` or any later nonce
  ///         (owners can pre-sign a queue), never an earlier one
  ///         (`NonceTooLow`). Executing moves `nonce()` to `txnNonce + 1`,
  ///         so the executed nonce and every skipped nonce below it are
  ///         consumed: their signatures can never be executed afterwards.
  function execTransaction(
    address to,
    uint256 value,
    bytes memory data,
    uint256 txnGas,
    uint256 txnNonce,
    uint256 validUntil,
    uint8 operation,
    bytes memory signatures
  ) public payable virtual nonReentrant returns (bool success) {
    success = _execExtended(to, value, data, txnGas, txnNonce, validUntil, operation, signatures);
    _emitEndOfLifeIfNear();
  }

  // Disabled overrides — the base wallet's overloads without an
  // `operation` byte always revert on this wallet; callers must use the
  // `operation`-carrying overloads above.

  function execTransaction(
    address /* to */,
    uint256 /* value */,
    bytes memory /* data */,
    uint256 /* txnGas */,
    bytes memory /* signatures */
  ) public payable virtual override returns (bool /* success */) {
    revert RequiresOperationByte();
  }

  function execTransaction(
    address /* to */,
    uint256 /* value */,
    bytes memory /* data */,
    uint256 /* txnGas */,
    uint256 /* validUntil */,
    bytes memory /* signatures */
  ) public payable virtual override returns (bool /* success */) {
    revert RequiresOperationByte();
  }

  // --------- EIP-712 hash + signature helpers ---------

  /// @notice EIP-712 typed-data hash. 7-field, binds `operation`.
  function generateHashOp(
    address to,
    uint256 value,
    bytes memory data,
    uint256 txnGas,
    uint256 txnNonce,
    uint256 validUntil,
    uint8 operation
  ) public view returns (bytes32) {
    return
      _hashTypedDataV4(
        keccak256(
          abi.encode(
            _TRANSACTION_TYPEHASH_OP,
            to,
            value,
            keccak256(data),
            txnGas,
            txnNonce,
            validUntil,
            operation
          )
        )
      );
  }

  /// @notice 7-arg view `isValidSignature` overload.
  function isValidSignature(
    address to,
    uint256 value,
    bytes memory data,
    uint256 txnGas,
    uint256 txnNonce,
    uint256 validUntil,
    uint8 operation,
    bytes memory signatures
  ) public view returns (bool valid) {
    bytes32 txHash = generateHashOp(to, value, data, txnGas, txnNonce, validUntil, operation);
    return _checkSignaturesOp(txHash, txnNonce, validUntil, signatures);
  }

  /// @dev View-side validator for the 7-field (`operation`-bound) hash:
  ///      rejects used nonces and expired deadlines, then defers to the
  ///      base `_checkSignatures` vote-counting core (the hash already
  ///      binds `operation`, so the counting logic is identical).
  function _checkSignaturesOp(
    bytes32 txHash,
    uint256 txnNonce,
    uint256 validUntil,
    bytes memory signatures
  ) internal view returns (bool valid) {
    if (isNonceUsed(txnNonce)) return false;
    if (validUntil != 0 && block.timestamp > validUntil) return false;
    return _checkSignatures(txHash, txnNonce, signatures);
  }

  /// @dev Mutating-side validator that records each vote's
  ///      `(nonce, owner)` slot via `_recordVote`. Defers to the base
  ///      `_validateSignatureForHash` core after the nonce / expiry gates:
  ///      a nonce below `nonce()` reverts `NonceTooLow`, one outside the
  ///      `uint96` range reverts `NonceOutOfRange`, and one invalidated by
  ///      `markNonceAsUsed` reverts `NonceAlreadyUsed`.
  function _validateSignatureOp(
    bytes32 txHash,
    uint256 txnNonce,
    uint256 validUntil,
    bytes memory signatures
  ) internal returns (bool valid) {
    uint256 currentNonce = nonce();
    if (txnNonce < currentNonce) revert NonceTooLow(txnNonce, currentNonce);
    if (txnNonce >= type(uint96).max) revert NonceOutOfRange(txnNonce);
    if (_noncesUsed[txnNonce]) revert NonceAlreadyUsed();
    if (validUntil != 0 && block.timestamp > validUntil) revert SignatureExpired();
    return _validateSignatureForHash(txHash, txnNonce, signatures);
  }

  // --------- Internal exec orchestrator ---------

  function _execExtended(
    address to,
    uint256 value,
    bytes memory data,
    uint256 txnGas,
    uint256 txnNonce,
    uint256 validUntil,
    uint8 operation,
    bytes memory signatures
  ) internal virtual returns (bool success) {
    if (operation > 1) revert InvalidOperation(operation);
    if (operation == 1 && to != address(this)) revert InvalidOperation(operation);

    // Run the same pre-exec gates (timelock reverse-route, guard,
    // allowlist) as the `_execTransaction` override, so every exec entry
    // point hits them.
    _preExecChecks(to, value, data);

    bytes32 txHash = generateHashOp(to, value, data, txnGas, txnNonce, validUntil, operation);
    // `_validateSignatureOp` reverts `SignatureExpired` past `validUntil`.
    if (!_validateSignatureOp(txHash, txnNonce, validUntil, signatures)) revert InvalidSignatures();

    // Consume `txnNonce` and every nonce below it before the call runs.
    _advanceNonceTo(uint96(txnNonce + 1));

    _requireGas(txnGas);
    uint256 gasBefore = gasleft();
    bytes memory returnData;
    if (operation == 0) {
      (success, returnData) = _rawCall(txnGas, to, value, data);
    } else {
      (success, returnData) = _rawDelegateCall(txnGas, to, data);
    }
    if (gasBefore - gasleft() >= txnGas) revert NotEnoughGas();
    if (success) {
      emit TransactionExecuted(msg.sender, to, value, data, txnGas, txnNonce);
      emit TransactionExecutedOp(msg.sender, to, value, data, txnGas, txnNonce, operation);
      // Post-exec guard hook, keyed by the exact 7-field hash the
      // owners signed so guards can correlate pre/post by hash.
      _postExecChecks(txHash);
    } else if (returnData.length > 0) {
      _revertWith(returnData);
    } else if (requireTxSuccess()) {
      revert TxSuccessRequired();
    } else {
      emit TxFailure(msg.sender, to, value, data, txnGas, txnNonce, returnData);
      emit TxFailureOp(msg.sender, to, value, data, txnGas, txnNonce, operation, returnData);
    }
  }

  /// @dev DELEGATECALL wrapper for `_execExtended` (the CALL twin,
  ///      `_rawCall`, lives in the base wallet): runs `target`'s code in this
  ///      wallet's storage context.
  function _rawDelegateCall(
    uint256 gasBudget,
    address target,
    bytes memory data
  ) internal virtual returns (bool success, bytes memory returnData) {
    assembly {
      success := delegatecall(gasBudget, target, add(data, 0x20), mload(data), 0, 0)
    }
    returnData = _collectReturnData();
  }

  // --------- ERC-4337 v0.7 ---------

  /// @dev Gate shared by the ERC-4337 entry points: only the pinned
  ///      EntryPoint may call them.
  function _requireFromEntryPoint() internal view {
    if (msg.sender != address(ENTRY_POINT)) revert NotEntryPoint();
  }

  /// @notice The 32-byte digest the wallet's owners vote on for a UserOp:
  ///         the EIP-191 (`personal_sign`) wrap of the EntryPoint's
  ///         `userOpHash`. The `userOpHash` already binds the full op
  ///         (sender, EntryPoint nonce, callData, gas fields), the
  ///         EntryPoint address, and the chain id, so a threshold of
  ///         votes on this digest authorizes exactly one op on one chain.
  ///         Owners can vote off-chain (ECDSA / EIP-1271 blobs in
  ///         `userOp.signature`, same `(owner, sig)[]` encoding as
  ///         `execTransaction`) or on-chain via `approveHash(digest)`.
  function userOpSigningHash(bytes32 userOpHash) public pure virtual returns (bytes32) {
    return MessageHashUtils.toEthSignedMessageHash(userOpHash);
  }

  /// @notice IAccount.validateUserOp (v0.7). Caller must be `ENTRY_POINT`.
  ///         Checks a threshold of owner votes over
  ///         `userOpSigningHash(userOpHash)` and returns 0 on success or 1
  ///         (`SIG_VALIDATION_FAILED`) on a failed signature check, then
  ///         transfers `missingAccountFunds` to the EntryPoint so the op's
  ///         gas is prefunded. Replay protection lives in the EntryPoint's
  ///         2D nonce scheme (`userOp.nonce` is validated and consumed
  ///         there and is part of `userOpHash`); the wallet's own
  ///         `_txnNonce` is neither read nor bumped on this path.
  /// @dev ERC-7562 (public bundler) compatibility: counting votes made by
  ///      EOA ECDSA signatures or by `approveHash` reads only the wallet's
  ///      own storage (`_approvedOwners`, `_approvedHashes`, the owner set),
  ///      which ERC-7562 allows. The exception is an EIP-1271 vote from a
  ///      contract owner: the wallet staticcalls that owner's
  ///      `isValidSignature`, which runs the owner's code and reads the
  ///      owner's storage. ERC-7562 validation rules forbid that, so public
  ///      bundlers reject UserOps whose votes include such a vote (e.g. from
  ///      a nested multisig). Those wallets need a private or permissive
  ///      bundler. The vote counting is identical to `execTransaction`; this
  ///      limit is documented, not enforced.
  function validateUserOp(
    PackedUserOperation calldata userOp,
    bytes32 userOpHash,
    uint256 missingAccountFunds
  ) external override returns (uint256 validationData) {
    _requireFromEntryPoint();
    validationData = _checkSignatures(userOpSigningHash(userOpHash), 0, userOp.signature)
      ? _SIG_VALIDATION_SUCCESS
      : _SIG_VALIDATION_FAILED;
    _payPrefund(missingAccountFunds);
  }

  /// @notice ERC-4337 execution entry point. `userOp.callData` must encode
  ///         a call to this function (`abi.encodeCall(this.execute, (to,
  ///         value, data))`) — the EntryPoint relays it to the account
  ///         verbatim after a successful `validateUserOp`. Runs the same
  ///         pre-exec gates as every other exec path (timelock
  ///         reverse-route, guard, allowlist) and bubbles the inner revert
  ///         on failure so the EntryPoint records the op as reverted.
  ///         On success it emits the base `TransactionExecuted` event with
  ///         `sender` = the EntryPoint, `txnGas` = the gas forwarded to the
  ///         call and `txnNonce` = 0 (the wallet nonce is not used on this
  ///         path; replay protection is the EntryPoint's 2D nonce). Indexers
  ///         can tell this path apart by `sender == ENTRY_POINT`. A failed
  ///         call reverts, so no event is emitted for it.
  /// @dev Not `nonReentrant`: access is limited to the EntryPoint, which
  ///      serialises the ops of a bundle, and the wallet relies on that
  ///      instead of its own reentrancy lock. A re-entrant call into
  ///      `execute` from the target is rejected because the caller is then
  ///      not the EntryPoint.
  /// @param to The address the wallet calls.
  /// @param value The wei forwarded with the call.
  /// @param data The calldata forwarded with the call.
  function execute(address to, uint256 value, bytes calldata data) external virtual {
    _requireFromEntryPoint();
    _preExecChecks(to, value, data);
    uint256 gasForwarded = gasleft();
    (bool success, bytes memory returnData) = _rawCall(gasForwarded, to, value, data);
    if (!success) _revertWith(returnData);
    emit TransactionExecuted(msg.sender, to, value, data, gasForwarded, 0);
    _guardAfterRawExecution(to, value, data, 0);
  }

  /// @dev Sends the EntryPoint the deposit it is missing to prefund the
  ///      current op. A failed transfer is deliberately not reverted on:
  ///      the EntryPoint re-checks the account's deposit right after and
  ///      fails the op with its own, more descriptive error.
  function _payPrefund(uint256 missingAccountFunds) internal virtual {
    if (missingAccountFunds != 0) {
      (bool success, ) = payable(msg.sender).call{ value: missingAccountFunds }('');
      (success);
    }
  }
}
