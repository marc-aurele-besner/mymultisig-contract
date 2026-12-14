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
