# Production deployments (hardware wallet)

Mainnet networks (`ethereum`, `bnb`, `polygon`) in `hardhat.config.ts` read **no private key**. They use `accounts: 'remote'`, so every transaction is signed on a hardware wallet through [Frame](https://frame.sh). Testnets (`sepolia`, `bnbTestnet`, `amoy`) still use `PRIVATE_KEY_<NET>_0x` from `.env`; the `*Fork` networks use the public test mnemonic and can never broadcast.

## Deployer account rules

- Use a **fresh account** on the hardware wallet used only for deployments. Never fund or reuse it for anything else.
- Use a **different account per environment** (e.g. one derivation index for mainnet, another for each other production chain you add) so one compromised or mis-selected account cannot affect another.
- **Never use the 2023 deployer `0x45C36f4D95ab36758a87F293aB998d6F5736eCcc`** on mainnet. `scripts/deployProduction.ts` (and `scripts/deploy.ts`) abort if that address is the signer.
- Fund the account with just enough native token for the deployment.

## Procedure

1. Install Frame, connect and unlock the Ledger (Ethereum app open, blind signing / contract data enabled), and add the deployment account in Frame.
2. Select that account in Frame and set Frame's chain to the target network.
3. Set in `.env`: `DEPLOYER_ADDRESS_MAINNET` (or `_BNB` / `_POLYGON`) to the address of the account selected in Frame. It is **required**: both `scripts/deployProduction.ts` and `scripts/deploy.ts` run the same hardware-signer checks and abort before sending anything unless the account selected in Frame equals it (case-insensitive). It also aborts if Frame's chain id differs from the network named on the command line. Optionally set `HARDWARE_SIGNER_URL` (default `http://127.0.0.1:1248`).
4. Dry run first against the fork (`DRY_RUN=1` is set by the script, nothing is broadcast or written to the address book): `yarn deploy-production-ethereumFork` (or `deploy-production-bnbFork`, `deploy-production-polygonFork`).
5. Check out the release tag (`git checkout vX.Y.Z`) with a clean working tree: a live run refuses to start otherwise (see "Release gate"). Deploy with Node 22: `yarn deploy-production-ethereum` (or `deploy-production-bnb`, `deploy-production-polygon`). It deploys through CREATE2 (see below). Confirm **each** transaction on the device and check the destination/data on its screen.
6. Source verification runs as part of the script (needs `ETHERSCAN_API_KEY`; set `SKIP_VERIFY=1` to skip it). Commit the updated `contractsAddressDeployed*.json`, which a live run writes.

Note that `RPC_MAINNET` / `RPC_BNB` / `RPC_POLYGON` are used only by the `*Fork` networks; on mainnet the node behind Frame (configured in Frame's chain settings) serves reads and broadcasts.

## CREATE2 deployment (`scripts/deployProduction.ts`)

`scripts/deploy.ts` deploys with plain CREATE and is kept for local development only (it runs the same hardware-signer checks). Production deploys use `scripts/deployProduction.ts`, which sends the three wallet deployers and the factory through [Arachnid's deterministic deployment proxy](https://github.com/Arachnid/deterministic-deployment-proxy) (`0x4e59b44847b379578588920cA78FbF26c0B4956C`) with fixed salts. The four addresses depend only on the compiled bytecode and `FACTORY_SALT` (`constants/extended.ts`), so they are the same on every chain, and so is every `createDeterministic*` wallet address.

Salts: the factory uses `FACTORY_SALT`; each deployer uses `keccak256(FACTORY_SALT ++ contractName)`. Order: `MyMultiSigDeployer`, `MyMultiSigExtendedDeployer`, `MyMultiSigAdvancedDeployer(extendedDeployer)`, `MyMultiSigFactory(simple, extended, advanced)`.

### Release gate

A live run (a real network, no `DRY_RUN=1`) aborts before anything is signed or sent unless **the git working tree is clean** (no modified, staged or untracked files) **and HEAD carries a release tag `vX.Y.Z`** (if several, the highest). The error lists what is wrong. Dry runs (`DRY_RUN=1`), the simulated hardhat network, local chains (31337, 9999) and every `*Fork` network skip the gate and only print a warning, so `yarn deploy-production-*Fork` keeps working on an untagged tree. The two address book files (`contractsAddressDeployed.json`, `contractsAddressDeployedHistory.json`) are the one exception: the run itself writes them after each deploy, so they may differ between runs (re-running after an interruption, or deploying to a second chain from the same tag). Any other change still blocks the run. The tag is never created by the script: tag the release first, then deploy from it.

What the script does, in order:

1. Checks the release gate (live runs only), selects the signer (hardware wallet on mainnets, same checks as `deploy.ts`) and checks the proxy exists with the expected code hash.
2. Predicts and prints every address, and which already have code.
3. Deploys only what is missing, and records each contract in the address book right after its own deploy (step 7). Re-running verifies instead of redeploying.
4. Checks each runtime code hash against the compiled artifact (immutable slots masked), the factory's three deployer immutables, the advanced deployer's `extendedDeployer`, and `version()`.
5. Smoke test: creates a simple and an extended wallet owned by the deployer (threshold 1) through `createDeterministic*` and executes one 0-value transaction on each. Skip with `SKIP_SMOKE=1`.
6. Verifies the source on Etherscan (`ETHERSCAN_API_KEY`) and on Sourcify. Skip with `SKIP_VERIFY=1`. A verification failure is reported and makes the process exit non-zero, after everything else ran.

7. On a live network only, saves each of the factory and the three deployers to `contractsAddressDeployed.json` and `contractsAddressDeployedHistory.json` right after its own deploy, so a run that stops later (for example in the smoke test) keeps what it deployed. Nothing is written on the simulated hardhat network, `localhost`, any `*Fork` network or with `DRY_RUN=1`.

   A re-run that finds the same address already recorded keeps the entry as it is and adds no history line. A contract that is on chain but has no entry (deployer and block unknown) is **not** written; the script warns, and the entry must be added by hand from its creation transaction. The script never writes an empty deployer, an empty block hash or block 0.

Each entry has the usual fields (`name`, `address`, `network`, `chainId`, `deployer`, `blockHash`, `blockNumber`, `deploymentDate`), `tag` set to the release tag, and `extra` with `create2`, `salt` (and `factoryName` for the factory) plus `extra.build`:

| Field | Source |
| --- | --- |
| `build.commit` | `git rev-parse HEAD` |
| `build.tag` | the release tag at HEAD |
| `build.solc.version`, `viaIR`, `evmVersion`, `optimizer.enabled`, `optimizer.runs` | the resolved `hardhat.config.ts` `solidity` settings of the active build profile (`default`) |
| `build.codeHash` | keccak256 of the runtime code read from the chain (immutables filled in) |
| `deployer`, `blockHash`, `blockNumber` | the deploy transaction receipt |

`hardhat run` forwards no extra arguments to the script, so options are environment variables, not `--` flags: `DRY_RUN=1`, `SKIP_SMOKE=1`, `SKIP_VERIFY=1`.

Use the same compiler settings and the same commit on every chain: any change to the bytecode (including the metadata hash) changes the addresses.

Dry run on a simulated fork, nothing is broadcast (needs the `RPC_*` of the chain, Node 22):

    yarn deploy-production-ethereumFork      # also sepoliaFork, bnbFork, bnbTestnetFork, polygonFork, amoyFork

On a live network, `DRY_RUN=1 npx hardhat run scripts/deployProduction.ts --network <net>` only prints the predictions and what already exists. Live run: `yarn deploy-production-ethereum` (or `sepolia`, `bnb`, `bnbTestnet`, `polygon`, `amoy`).
