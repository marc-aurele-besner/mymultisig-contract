# 💰 MyMultiSig.app Smart Contract (Beta) 🚀

[![license](https://img.shields.io/github/license/jamesisaac/react-native-background-task.svg)](https://opensource.org/licenses/MIT)

A minimalistic Solidity smart contract designed for secure and streamlined transactions, MyMultiSig.app simplifies the multisig process for an easy and convenient experience 💻. The contract is integrated with the mymultisig.app web app for an enhanced user experience 📱.

🔥 This smart contract is a multi-signature wallet, which means that a certain number of owners need to sign off on a transaction before it's executed. 💰

💻 The code is written in Solidity and uses three external libraries, ReentrancyGuard, EIP712 and IERC1271, for added security and interop. 🔒

✨ EIP-1271 support: the wallet exposes the standard `isValidSignature(bytes32,bytes)` entry point so it can act as a signer for other Safe / multisig instances, SIWE verifiers, NFT marketplaces, etc. Contract owners ("nested wallets") can also vote on the wallet's transactions via their own EIP-1271 entry — the wallet's signature validation is agnostic to whether each vote is an EOA ECDSA signature or a contract-owned EIP-1271 blob.

📈 The contract keeps track of various important details, like the name of the contract, the transaction nonce, the number of owners, and who the owners are. 📝

🎉 The contract also has events for adding and removing owners, changing the threshold, executing and failing transactions, and reaching the end of its life (when the nonce hits a certain limit). 💬

💬 When you're ready to make a transaction, you can call the execTransaction function and pass along the destination address, the amount of Ether to transfer, any data you want to include, the gas limit, and the signatures from the necessary owners. 💸

💻 The signatures are verified using the \_validateSignature function, and the transaction is executed using the call opcode in assembly. 💻

🎉 If the signatures are valid and there's enough gas, the transaction is a success and a TransactionExecuted event is emitted. If not, a TransactionFailed event is emitted. 💬

## 🔒 Advantages of Using MyMultiSig.app

1. **Security:** 🔒 A multisig contract requires multiple signatures before a transaction can be executed, making it more secure compared to a single signature transaction.

2. **Decentralization:** 💪 The multisig contract can be managed by multiple parties, promoting decentralization and reducing the risk of a single point of control.

3. **Flexibility:** 💡 The contract can be customized to fit the specific requirements of different organizations, including the number of signatures required and the threshold.

4. **Transparency:** 🔍 All transactions executed by the multisig contract are recorded on the Ethereum blockchain, providing a transparent and auditable trail of all transactions.

_Note: This smart contract is currently in beta, use at your own risk._

## 🔌 EIP-1271

The wallet implements the [EIP-1271](https://eips.ethereum.org/EIPS/eip-1271) standard:

```solidity
function isValidSignature(bytes32 hash, bytes calldata signature)
    external view returns (bytes4 magicValue);
```

`signature` is an ABI-encoded `(address owner, bytes sig)[]` of owner votes. Owners do not sign `hash` itself. They sign the wallet-bound hash `getMessageHash(abi.encode(hash))`, which is the EIP-712 hash of `MyMultiSigMessage(bytes message)` with `message = abi.encode(hash)` under this wallet's domain (name, version, chainId, wallet address). For each entry the wallet either `ecrecover`s a 65-byte ECDSA signature over that wallet-bound hash (EOA owner) or `staticcall`s `isValidSignature(walletHash, sig)` on the owner with a 200k gas stipend (contract owner). If the count of valid votes reaches `threshold`, returns the magic value `0x1626ba7e`; otherwise `0xffffffff`.

The binding was added in 0.5.2. On 0.5.0 wallets owners signed `hash` directly, so one vote blob was valid on every wallet with the same owners, and an owner's EOA signature over a hash (a Permit2 permit for their own address, for example) also counted as a wallet vote.

An owner signs a vote with standard EIP-712 typed data:

```ts
const sig = await owner.signTypedData(
  { name: await wallet.name(), version: await wallet.version(), chainId, verifyingContract: wallet.target },
  { MyMultiSigMessage: [{ name: 'message', type: 'bytes' }] },
  { message: ethers.AbiCoder.defaultAbiCoder().encode(['bytes32'], [hash]) },
)
```

A nested wallet owner gets asked `isValidSignature(parentWalletHash, blob)`, so its own owners sign `MyMultiSigMessage(abi.encode(parentWalletHash))` under the nested wallet's domain.

Off-chain, building the signature blob is one line:

```ts
import { ethers } from 'ethers'
const blob = ethers.utils.defaultAbiCoder.encode(
  ['tuple(address owner, bytes sig)[]'],
  [[{ owner: owner1, sig: sig1 }, { owner: owner2, sig: sig2 }]],
)
```

The same encoding is used by `execTransaction` and `isValidSignature(address,...,bytes)`. The pre-0.2.0 flat 65-byte chunk format is no longer supported — this is a breaking change documented in the v0.2.0 release notes.

## ⏰ v0.3.0 — deadlines, revokes, atomic batches

v0.3.0 hardens the wallet against three treasury pain points:

1. **`validUntil` deadline.** Every EIP-712 transaction hash now binds a `uint256 validUntil` field. Signers set a Unix timestamp past which the signature is invalid; `execTransaction` reverts with `SignatureExpired()` if a stale payload shows up. `validUntil == 0` means "no expiry" — legacy wallets keep working as long as they pass `0`. **Breaking**: every v0.2.0 off-chain payload is invalidated; update your signer to include `validUntil` in the typed-data `Transaction` struct and pass it through to `execTransaction`. The new 6-arg base-wallet overload `execTransaction(to, value, data, gas, validUntil, signatures)` and the 7-arg Extended overload `execTransaction(to, value, data, gas, nonce, validUntil, signatures)` are the supported entry points.

2. **`revokeApproval(bytes32 hash)`.** An owner can now withdraw their own on-chain approval without burning the whole nonce. Self-only — no admin override — reverts with `NotApproved()` if you try to revoke something you never approved. Emits `RevokeApproval(address indexed owner, bytes32 indexed hash)`.

3. **`multiRequestStrict(address[], uint256[], bytes[], uint256[])`.** New atomic-batch entry point: reverts the whole transaction on first failure (no partial side effects, no `MultiRequestExecuted` event). Use it when the second call depends on the first (e.g. approve-then-swap). Failure bubbles as `BatchCallFailed(uint256 index, bytes reason)`. The original `multiRequest` continues to be best-effort — every call runs, partial failures are surfaced via the existing `successes[]` / `returnData[]` arrays.

As of v0.5.0 every wallet class — `MyMultiSig`, `MyMultiSigExtended`, `MyMultiSigFactorable`, and the `MyMultiSigFactory` — returns the same canonical string from `version()`, currently `'0.5.3'`. The EIP-712 domain separator is fixed at deploy time and is now shared across the wallet family; only the typehash differs (base 6-field vs extended 7-field with `operation`). Helpers in `test/shared/signatures.ts`, `test/shared/functions.ts`, and the Foundry equivalents have been updated to thread `validUntil` / `operation` through the right typehash; see the test suite for usage patterns.

The npm package 0.5.4 ships the same contracts as 0.5.3, so `version()` still returns `'0.5.3'`. The package corrects the EntryPoint v0.7 address constant.

## 🛡️ v0.4.0 — Timelock, Guard, Allowances, Modules

`MyMultiSigExtended` v0.4.0 adds four optional features, all **disabled by default** so previously-deployed wallets behave unchanged until the new setters are called. Every wallet class returns the same `version()` string, currently `'0.5.3'`.

### 1. ⏰ Timelock on sensitive calls

Schedule/ready pattern. Once `timelockDelay` is non-zero, a call is "sensitive" (must be scheduled) when:

- its `value` meets the configured wei threshold;
- it targets `address(this)` at a sensitive selector — every privileged admin setter by default (incl. `enableModule`/`disableModule` and `setTokenSensitiveThreshold`), except the cancel-type `markNonceAsUsed` and `cancelScheduled`, which stay instant;
- it is a `multiRequest` / `multiRequestStrict` batch holding any sensitive inner call, or whose inner values sum to the wei threshold — such a batch is scheduled and executed as one unit;
- it moves or grants tokens on another contract: ERC-20 `transfer` / `transferFrom` / `approve` / `increaseAllowance` at or above `tokenSensitiveThreshold(token)` (default `0` = every amount), ERC-721 / ERC-1155 `safeTransferFrom` / `safeBatchTransferFrom`, and `setApprovalForAll(operator, true)`. `setApprovalForAll(operator, false)` stays instant. `approve(spender, 0)` is delayed at the default threshold `0`, because ERC-721 shares the `approve` selector and `0` is a valid token id; on a fungible token with a non-zero threshold it falls below the threshold and runs instantly;
- it targets an enabled module (e.g. `grantSessionKey`), except `revokeSessionKey`.

`setSensitiveSelector(sel, bool)` overrides both rule sets: on self-calls it replaces the admin default, on other targets `true` forces `sel` sensitive everywhere and `false` exempts it from the token / module rules. Calls a module makes through `execTransactionFromModule` are not delayed; granting the module that power is. A module can never reach the wallet's own storage (see Modules below), so owner, threshold, guard, timelock and module changes always go through the owner quorum and the timelock.

```solidity
wallet.execTransaction(address(wallet), 0,
    abi.encodeWithSignature("setTimelockDelay(uint256)", 1 days), gas, sigs);
// Direct addOwner(...) now reverts SensitiveCallRequiresDelay. Schedule instead:
wallet.scheduleTransaction(target, 0, addOwnerCalldata, gas, nonce, validUntil, sigs);
// After timelockDelay seconds:
wallet.executeScheduled(target, 0, addOwnerCalldata, gas, nonce, validUntil, sigs);
```

**Gotchas:** schedule is keyed by `txHash`, so any payload mutation produces a new id. Replays are blocked by a `type(uint256).max` sentinel. `validUntil` bounds the whole schedule window (re-checked at execute). `executeScheduled` deliberately does NOT bump `_txnNonce` (the (nonce, owner) anti-replay slots consumed at schedule time already block any further tx at this nonce without fresh sigs).

### 2. 🛡️ Transaction guard + built-in allowlist

Pluggable `ITransactionGuard` (pre-call `checkTransaction` + post-call `checkAfterExecution`). Reverts are wrapped into `GuardReverted(guard, reason)`. A built-in target allowlist is also available for off-chain / no-guard use.

```solidity
wallet.execTransaction(address(wallet), 0,
    abi.encodeWithSignature("setGuard(address)", guardAddr), gas, sigs);
wallet.execTransaction(address(wallet), 0,
    abi.encodeWithSignature("setAllowedTarget(address,bool)", safeTarget, true), gas, sigs);
```

**Gotchas:** the allowlist is OFF until the first `setAllowedTarget(...)` flips it on. Calls to the wallet itself are exempt, so admin functions (`disableAllowlist`, owner and threshold changes, ...) stay reachable; the guard still sees them. Guard + allowlist apply inside `multiRequest*` (per inner call) and `execTransactionFromModule`. By default a `checkAfterExecution` failure is only logged (`PostExecutionGuardFailed`). Set the guard with `setStrictGuard(guard)` instead of `setGuard(guard)` to make it revert the whole transaction (`GuardReverted`) on every path that runs it: `execTransaction`, `executeScheduled`, the allowance path, `execTransactionFromModule` and ERC-4337 `execute` (a batch is checked once, after its last inner call). `setGuard(address(0))` removes the guard and leaves strict mode even when the guard reverts on every call; `setGuard(guard)` keeps the guard but leaves strict mode.

### 3. 💸 Per-owner daily spending allowance

Single-signer entry point: `execTransactionWithSpendingAllowance(to, value, data, gas, validUntil, signatures)`. Requires a single 65-byte ECDSA sig that recovers to `msg.sender`, who must be a current owner with a non-zero daily cap. The path only moves the native coin: `data` must be empty (`AllowanceDataNotAllowed`), and `to` may not be the wallet itself, an enabled module or the EntryPoint (`AllowanceTargetNotAllowed`). Token transfers, approvals and other contract calls always go through the threshold.

```solidity
wallet.execTransaction(address(wallet), 0,
    abi.encodeWithSignature("setDailySpendingLimit(address,uint256)", owner01, 5 ether), gas, sigs);
bytes memory sig = sign(owner01, wallet, recipient, 1 ether, "0x", gas, nonce, 0);
wallet.execTransactionWithSpendingAllowance(recipient, 1 ether, "0x", gas, 0, sig);
```

**Gotchas:** 24h relative window per owner (not UTC midnight). Commit-on-success: failed inner calls don't burn the cap. The allowance path does NOT bump `_txnNonce` (it's a UX shortcut).

### 4. 🧩 Modules / plugins

Linked-list enabled module registry (Safe `ModuleManager` pattern). Modules bypass the signature threshold — they're operational plugins (session keys, streaming, automation) that act on other contracts. They cannot rewrite the wallet's own storage: `execTransactionFromModule` accepts only `operation == 0` (CALL; anything else reverts `InvalidModuleOperation`) and rejects `to == address(wallet)` with `ModuleSelfCallNotAllowed`, so a module can never call the `onlyThis` admin functions or DELEGATECALL code into the wallet. Use `MyMultiSigFactory.createMyMultiSigAdvanced` for distinct factory bookkeeping.

```solidity
wallet.execTransaction(address(wallet), 0,
    abi.encodeWithSignature("enableModule(address)", moduleAddr), gas, sigs);
module.execCall(target, value, data);     // CALL (op=0), target != wallet
```

**Gotchas:** `disableModule(prev, module)` follows Safe's strict pattern — when the module is the head, `prev` MUST be `address(0)`; otherwise `_modulesNext[prev] == module` must hold. Module-driven calls do NOT bump `_txnNonce`. Guard + allowlist still apply; timelock does NOT.

#### Session keys (`SessionKeyModule`)

A shared module for time-bounded, scope-limited temporary signers. One instance serves every wallet on a chain and lives at the same address everywhere: `0x619d38bc5e4b367c22A7D76dECaB96a1Ad8E0888`, deployed through the canonical CREATE2 deployer with the salt and init code in `constants/sessionKeyModule.ts`. Deploy it on a new chain with `yarn deploy-session-key-module --network <name>` (idempotent).

The wallet enables the module, then grants a key with a threshold-signed call to `grantSessionKey(key, validAfter, validUntil, ethBudget, targets, selectors)`. The key holder calls `executeWithSessionKey(wallet, to, value, data)` directly; any single owner can `revokeSessionKey(wallet, key)`.

**Gotchas:** `ethBudget` only meters native value (`msg.value` of each call). ERC-20 `transfer` / `approve` calls on an allowed token target move tokens without touching the budget, so restrict selectors on token targets. Targets can never be the wallet, the module itself or any module enabled on the wallet. With the wallet allowlist on, every session target must also be allowlisted.

### Factory + introspection

`MyMultiSigFactory.createMyMultiSigAdvanced(...)` produces the v0.4.0 wallet through a new `MyMultiSigAdvancedDeployer` (a tiny wrapper that defers to `MyMultiSigExtendedDeployer`; the v0.4.0 wallet bytecode is currently identical to v0.3.0 Extended, and the distinction lives in factory bookkeeping until a future Advanced-only release).

`advancedFeaturesEnabled()` returns a bitmask (1=timelock, 2=guard, 4=allowlist, 8=allowance, 16=module) for UI/explorer use.

### Factory bookkeeping (v0.4.0)

The factory now tracks per-type counts and exposes an address-keyed type lookup:

```solidity
uint256 simpleCount();      // base MyMultiSig wallets
uint256 extendedCount();     // MyMultiSigExtended (incl. Advanced)
uint256 advancedCount();     // wallets created via the Advanced deployer
uint256 creationTypeCount(MyMultiSigFactorableModels.CreationType);
MyMultiSigFactorableModels.CreationType creationTypeOf(address wallet);
bool isExtended(address wallet);    // true for Extended + Advanced
```

`MyMultiSigAdvancedTests()` is the new exported test group in `test/shared/tests.ts` (entry files `test/MyMultiSigAdvanced.test.ts` and `test/MyMultiSigAdvancedFromFactory.test.ts`); Foundry mirrors under `contracts/test/shared/tests.t.sol`. Helpers (`setTimelockDelay`, `enableModule`, …) live in `test/shared/functions.ts`.

### Cleanups bundled with v0.4.0

- `MyMultiSig.verifyNonce(uint256)` removed (zero references).
- `MyMultiSig._changeThreshold` now emits `ThresholdChanged(uint256)` (event declared at line 52 but never previously emitted).

## 🚀 v0.5.0 — DELEGATECALL op + ERC-4337 rolled into `MyMultiSigExtended`

> ⚠️ **v0.5.0 ships the new wallet features as additions to the existing `MyMultiSigExtended` class — there is no separate wallet contract beyond `MyMultiSigExtended`.** All wallets deployed through the factory after this release are `MyMultiSigExtended` instances that now also expose the `operation` byte and the `IAccount` surface.

`MyMultiSigExtended` v0.5.0 adds three forward-looking capabilities on top of the existing v0.4.0 features (timelock, guard, allowance, modules):

### 1. 🛡️ `operation` byte on the owner-signed `execTransaction`

A new `uint8 operation` parameter is bound into the EIP-712 typed-data payload. Three new `execTransaction` overloads:

```solidity
execTransaction(to, value, data, gas, operation, signatures) -> success
execTransaction(to, value, data, gas, validUntil, operation, signatures) -> success
execTransaction(to, value, data, gas, txnNonce, validUntil, operation, signatures) -> success
```

`operation == 0` (default) → standard CALL. `operation == 1` → DELEGATECALL into `to`, gated to **`to == address(this)`**; it is only available behind the owner threshold (`execTransactionFromModule` accepts CALL only). Anything else reverts with the new custom error `InvalidOperation(uint8 op)`.

⚠️ **Breaking**: the pre-existing 5/6/7-arg `execTransaction` overloads on `MyMultiSigExtended` are **disabled** — they now revert with `RequiresOperationByte()`. All frontends must switch to the new overloads that include `operation`. The base `MyMultiSig` wallet is **untouched** and continues to expose the old 5/6-arg signatures against the v0.4.0 typehash.

⚠️ **EIP-712 footer changed.** The new typehash binds `operation`:
```
Transaction(address to, uint256 value, bytes data, uint256 gas, uint96 nonce, uint256 validUntil, uint8 operation)
```
Existing v0.4.0 `MyMultiSigExtended` signatures do **not** validate on v0.5.0 wallets because the typehash includes `operation`. Migrate your off-chain signer to bind `operation` (default `0`) into the typed data before deploying.

### 2. ⚡ ERC-4337 v0.7 account abstraction

`MyMultiSigExtended` implements `IAccount` against an immutable `IEntryPoint` v0.7 address passed at construction. The canonical EntryPoint v0.7 address (same on every EVM chain) is `0x0000000071727De22E5E9d8BAf0edAc6f37da032`.

Constructor signature: `new MyMultiSigExtended(name, owners, threshold, isOnlyOwnerRequest, entryPoint)`. Bundler flow:

1. Bundler calls `EntryPoint.handleOps([userOp], beneficiary)`.
2. EntryPoint calls the wallet's `validateUserOp(PackedUserOperation, bytes32 userOpHash, uint256 missingAccountFunds)`. Requires `msg.sender == ENTRY_POINT`. Counts owner votes over `userOpSigningHash(userOpHash)` (the EIP-191 wrap of `userOpHash`) with the same vote counting as `execTransaction`, returns `0` on success / `1` (`SIG_VALIDATION_FAILED`) on failure, and pays `missingAccountFunds` to the EntryPoint. Replay protection is the EntryPoint's 2D nonce; the wallet's own nonce is not used.
3. EntryPoint calls `execute(address to, uint256 value, bytes data)` with `userOp.callData = abi.encodeCall(execute, (to, value, data))`. It runs the same pre-exec gates as every other path (timelock reverse-route, guard, allowlist) and bubbles an inner revert.

Paymaster support drops out naturally: a paymaster can pre-fund via `EntryPoint.depositTo(address(this))`.

**Limits an integrator must know:**

- **Contract owners and public bundlers.** Counting votes made by EOA ECDSA signatures or by `approveHash` reads only the wallet's own storage (`_approvedOwners`, `_approvedHashes`, the owner set), which [ERC-7562](https://eips.ethereum.org/EIPS/eip-7562) allows. The exception is an EIP-1271 vote from a contract owner: the wallet staticcalls that owner's `isValidSignature`, which runs the owner's code and reads the owner's storage. ERC-7562 forbids that, so public bundlers reject UserOps whose votes include such a vote (for example from a nested multisig). Those wallets work only with a private or permissive bundler. Votes given by EOA ECDSA signatures or by `approveHash` are not affected by this limit. The vote counting is deliberately the same as `execTransaction`; the limit is documented, not enforced on-chain.
- **Indexing `execute`.** A successful `execute` emits the base `TransactionExecuted` event with `sender` = the EntryPoint, `txnGas` = the gas forwarded to the call and `txnNonce` = `0` (the wallet nonce is not used on this path). Filter on `sender == ENTRY_POINT` to tell it from `execTransaction`. A failed call reverts, so no event is emitted for it. The EntryPoint's own `UserOperationEvent` still carries the op hash, nonce and gas accounting.
- **Reentrancy.** `execute` is not `nonReentrant`: it relies on the EntryPoint (the only allowed caller) to serialise ops. A target that calls back into `execute` is rejected because it is not the EntryPoint.
- **`allowOnlyOwnerRequest()` is not a security control.** It returns the `isOnlyOwnerRequest` flag set at construction and nothing on-chain reads it. It is an off-chain policy hint (enforced, if at all, by an app or API). On-chain, anyone who holds enough valid owner votes can execute.

### 3. 🌐 CREATE2 deterministic wallets

The factory exposes a deterministic (CREATE2) creation path next to each classic one. Wallets deploy via salted creation (`new MyMultiSig{salt: ...}(...)` inside the deployers) — full creation bytecode, ordinary constructors, no proxies and no `Initializable` — so the deployed wallets are byte-identical to the classic-path ones.

| Classic (CREATE) | Deterministic (CREATE2) | Predict without deploying |
| --- | --- | --- |
| `createMultiSig(name, owners, threshold)` | `createDeterministicMultiSig(..., salt)` | `predictMultiSigAddress(creator, ..., salt)` |
| `createMyMultiSigExtended(...)` | `createDeterministicMyMultiSigExtended(..., salt)` | `predictMyMultiSigExtendedAddress(creator, ..., salt)` |
| `createMyMultiSigAdvanced(...)` | `createDeterministicMyMultiSigAdvanced(..., salt)` | `predictMyMultiSigAdvancedAddress(creator, ..., salt)` |

Address derivation:

- The factory forwards `computeSalt(msg.sender, salt) = keccak256(abi.encode(creator, salt))` to the deployer, so two creators using the same salt never race for one address.
- Each deployer additionally namespaces the salt by its **direct caller** (`keccak256(abi.encode(msg.sender, salt))`) before the CREATE2. A third party calling a deployer directly therefore lands in its own address space and can never squat an address that a factory-mediated deploy resolves to. It also keeps Advanced deploys (routed through `MyMultiSigAdvancedDeployer` → `MyMultiSigExtendedDeployer`) collision-free against Extended deploys that share a salt and constructor arguments.
- The final wallet address is a pure function of `(deployer address, creator, salt, constructor arguments)`. Deploy the factory + deployer set at the same addresses on several chains (see `FACTORY_SALT` / `CANONICAL_CREATE2_DEPLOYER` in `constants/extended.ts`) and the same creator + salt + arguments yield the **same wallet address on every chain**.

Re-using a salt with identical arguments reverts (the CREATE2 target address is occupied). ERC-4337 note: `validateUserOp` requires the wallet to be already deployed (`userOp.sender == address(this)`); the deterministic path gives counterfactual **addresses**, not initCode-based counterfactual deployment.

### Migration story

Existing v0.4.0 wallets (deployed before this release) stay frozen at their original bytecode — they bind to the old 6-field EIP-712 typehash and the same EIP-712 domain separator format but with `version() == '0.5.0'` (matching the unified v0.5.0 versioning) and do **not** have the v0.5.0 operation-byte surface. To migrate, the owners redeploy `MyMultiSigExtended` with the new constructor (passing `entryPoint`) and move funds.

### Cleanups bundled with v0.5.0

- **Single canonical version `0.5.0` across every contract.** `MyMultiSig.version()`, `MyMultiSigExtended.version()`, `MyMultiSigFactorable.version()`, `MyMultiSigFactory.version()` (inherited), `package.json`, and the `CONTRACT_VERSION` TS constant all return `'0.5.0'`. The EIP-712 domain separator is therefore shared across the whole wallet family; only the typehash differs.
- `MyMultiSigExtendedDeployer.deployMyMultiSigExtended(...)` and `MyMultiSigAdvancedDeployer.deployMyMultiSigAdvanced(...)` now take an `entryPoint` argument and forward it through.
- `MyMultiSigFactorable.createMyMultiSigExtended(...)` and `createMyMultiSigAdvanced(...)` now take an `entryPoint` and forward it.
- New custom errors: `InvalidOperation(uint8)`, `NotEntryPoint()`, `InvalidNonce(expected, got)`, `RequiresOperationByte()`. New events: `TransactionExecutedOp(...)`, `TxFailureOp(...)`, `UserOpExecuted(bytes32 userOpHash, uint256 nonce)`.

## 🔧 Install Dependencies

To install all necessary dependencies, run the following command:

```shell
yarn
```

## 💻 Run Tests

To run tests, you have the option to use either Hardhat or Foundry.

### 🔨 Hardhat Tests

To run tests using Hardhat, use the following command:

```shell
yarn hardhat test
```

Additionally, you can run a coverage report using Hardhat with the following command:

```shell
yarn coverage
```

### 🔥 Foundry Tests

To run tests using Foundry, use the following command:

```shell
forge test
```

### 💥 Hardhat & Foundry Tests

To run tests using both Hardhat and Foundry, use the following command:

```shell
yarn test
```

## 🚀 Deploy Locally

To deploy the contract locally, you'll need to run a node with Hardhat.

In a first terminal, run the following command to start the Hardhat node:

```shell
npx hardhat node
```

In a second terminal, while the node is active, run the following command to deploy the contract:

```shell
yarn deploy-localhost
```

## 🔐 Deploy to mainnet

Mainnet networks (`ethereum`, `bnb`, `polygon`) take no private key: they sign with a hardware wallet through Frame, using a fresh deployer account per environment. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## 🙏 Acknowledgements

This project relies on the amazing work done by the Hardhat and Foundry teams. Thank you for your contributions to the Ethereum community!

- [Hardhat Documentation](https://hardhat.org/docs/)
- [Foundry Documentation](https://book.getfoundry.sh/)
