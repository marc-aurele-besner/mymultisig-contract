# Production deployments (hardware wallet)

Mainnet networks (`ethereum`, `bnb`, `polygon`) in `hardhat.config.ts` read **no private key**. They use `accounts: 'remote'`, so every transaction is signed on a hardware wallet through [Frame](https://frame.sh). Testnets (`sepolia`, `bnbTestnet`, `amoy`) still use `PRIVATE_KEY_<NET>_0x` from `.env`; the `*Fork` networks use the public test mnemonic and can never broadcast.

## Deployer account rules

- Use a **fresh account** on the hardware wallet used only for deployments. Never fund or reuse it for anything else.
- Use a **different account per environment** (e.g. one derivation index for mainnet, another for each other production chain you add) so one compromised or mis-selected account cannot affect another.
- **Never use the 2023 deployer `0x45C36f4D95ab36758a87F293aB998d6F5736eCcc`** on mainnet. `scripts/deploy.ts` aborts if that address is the signer.
- Fund the account with just enough native token for the deployment.

## Procedure

1. Install Frame, connect and unlock the Ledger (Ethereum app open, blind signing / contract data enabled), and add the deployment account in Frame.
2. Select that account in Frame and set Frame's chain to the target network.
3. Set in `.env`: `DEPLOYER_ADDRESS_MAINNET` (or `_BNB` / `_POLYGON`) to the address of the account selected in Frame. It is **required**: `scripts/deploy.ts` aborts before sending anything unless the account selected in Frame equals it (case-insensitive). It also aborts if Frame's chain id differs from the network named on the command line. Optionally set `HARDWARE_SIGNER_URL` (default `http://127.0.0.1:1248`).
4. Dry run first against the fork: `yarn deploy-ethereumFork` (then revert any change to `contractsAddressDeployed*.json`).
5. Deploy with Node 22: `yarn deploy-ethereum` (or `deploy-bnb`, `deploy-polygon`). Confirm **each** transaction on the device and check the destination/data on its screen.
6. Verify the contracts with `npx hardhat verify --network <net> <address> <args>` (needs `ETHERSCAN_API_KEY`), and commit the updated address book.

Note that `RPC_MAINNET` / `RPC_BNB` / `RPC_POLYGON` are used only by the `*Fork` networks; on mainnet the node behind Frame (configured in Frame's chain settings) serves reads and broadcasts.

## CREATE2 deployment (`scripts/deployProduction.ts`)

`scripts/deploy.ts` deploys with plain CREATE and is for local development. Production deploys use `scripts/deployProduction.ts`, which sends the three wallet deployers and the factory through [Arachnid's deterministic deployment proxy](https://github.com/Arachnid/deterministic-deployment-proxy) (`0x4e59b44847b379578588920cA78FbF26c0B4956C`) with fixed salts. The four addresses depend only on the compiled bytecode and `FACTORY_SALT` (`constants/extended.ts`), so they are the same on every chain, and so is every `createDeterministic*` wallet address.

Salts: the factory uses `FACTORY_SALT`; each deployer uses `keccak256(FACTORY_SALT ++ contractName)`. Order: `MyMultiSigDeployer`, `MyMultiSigExtendedDeployer`, `MyMultiSigAdvancedDeployer(extendedDeployer)`, `MyMultiSigFactory(simple, extended, advanced)`.

What the script does, in order:

1. Selects the signer (hardware wallet on mainnets, same checks as `deploy.ts`) and checks the proxy exists with the expected code hash.
2. Predicts and prints every address, and which already have code.
3. Deploys only what is missing. Re-running verifies instead of redeploying.
4. Checks each runtime code hash against the compiled artifact (immutable slots masked), the factory's three deployer immutables, the advanced deployer's `extendedDeployer`, and `version()`.
5. Smoke test: creates a simple and an extended wallet owned by the deployer (threshold 1) through `createDeterministic*` and executes one 0-value transaction on each. Skip with `--skip-smoke`.
6. Verifies the source on Etherscan (`ETHERSCAN_API_KEY`) and on Sourcify. Skip with `--skip-verify`. A verification failure is reported and makes the process exit non-zero, after everything else ran.

Use the same compiler settings and the same commit on every chain: any change to the bytecode (including the metadata hash) changes the addresses.

Dry run on a simulated fork, nothing is broadcast (needs the `RPC_*` of the chain, Node 22):

    yarn deploy-production-ethereumFork      # also sepoliaFork, bnbFork, bnbTestnetFork, polygonFork, amoyFork

On a live network, `DRY_RUN=1 npx hardhat run scripts/deployProduction.ts --network <net>` only prints the predictions and what already exists. Live run: `yarn deploy-production-ethereum` (or `sepolia`, `bnb`, `bnbTestnet`, `polygon`, `amoy`).
