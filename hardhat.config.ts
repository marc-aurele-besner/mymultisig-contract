import { defineConfig, configVariable } from 'hardhat/config'
import hardhatEthers from '@nomicfoundation/hardhat-ethers'
import hardhatChaiMatchers from '@nomicfoundation/hardhat-ethers-chai-matchers'
import hardhatMocha from '@nomicfoundation/hardhat-mocha'
import hardhatNetworkHelpers from '@nomicfoundation/hardhat-network-helpers'
import hardhatTypechain from '@nomicfoundation/hardhat-typechain'
import hardhatVerify from '@nomicfoundation/hardhat-verify'
import * as dotenv from 'dotenv'

dotenv.config()

// Mainnet networks (ethereum, bnb, polygon) take no private key. They sign
// through a hardware wallet exposed as a local JSON-RPC signer: Frame
// (https://frame.sh) listens on 127.0.0.1:1248 and forwards eth_sendTransaction
// to a connected Ledger/Trezor. Override with HARDWARE_SIGNER_URL if needed.
// See docs/DEPLOYMENT.md.
const hardwareSignerUrl = process.env.HARDWARE_SIGNER_URL || 'http://127.0.0.1:1248'

export default defineConfig({
  plugins: [hardhatEthers, hardhatChaiMatchers, hardhatMocha, hardhatNetworkHelpers, hardhatTypechain, hardhatVerify],
  solidity: {
    compilers: [
      {
        version: '0.8.24',
        settings: {
          optimizer: {
            enabled: true,
            runs: 100,
          },
          // Compile through Yul IR — keeps MyMultiSigExtended under the
          // EIP-170 size limit. Must stay in sync with `via_ir` in foundry.toml.
          viaIR: true,
          // OZ v5 uses `mcopy` (introduced in the Cancun hardfork). Pin the
          // compiler EVM version to `cancun` so the bytecode resolves
          // `mcopy` instead of falling back to a missing-opcode error.
          evmVersion: 'cancun',
        },
      },
    ],
  },
  networks: {
    default: {
      type: 'edr-simulated',
      chainType: 'l1',
      accounts: {
        mnemonic: 'test test test test test test test test test test test junk',
      },
      // Pin to `cancun` so OZ v5's `mcopy` opcode resolves at compile time.
      // Cancun does not enforce the EIP-7825 16M per-tx gas cap (added in
      // Osaka), so v0.5.0 wallet deploys that pass explicit
      // `gasLimit: 50_000_000` (see `test/shared/setup.ts`) still run.
      // Must stay in sync with `evm_version: 'cancun'` in `foundry.toml`.
      hardfork: 'cancun',
      transactionGasCap: 281474976710655n,
      blockGasLimit: 0x1fffffffffffff,
      gas: 30_000_000n,
      gasPrice: 8_000_000_000n,
    },
    localhost: {
      type: 'http',
      chainType: 'l1',
      url: 'http://127.0.0.1:8545',
      accounts: { mnemonic: 'test test test test test test test test test test test junk' },
      chainId: 31337,
    },
    anvil: {
      type: 'http',
      chainType: 'l1',
      url: 'http://127.0.0.1:8545',
      accounts: { mnemonic: 'test test test test test test test test test test test junk' },
      chainId: 31337,
    },
    anvil9999: {
      type: 'http',
      chainType: 'l1',
      url: 'http://127.0.0.1:8546',
      accounts: { mnemonic: 'test test test test test test test test test test test junk' },
      chainId: 9999,
    },
    ethereum: {
      type: 'http',
      chainType: 'l1',
      // Hardware-wallet signing: no private key is ever read. `url` is the signer
      // endpoint (Frame by default) and every transaction is signed on the device.
      url: hardwareSignerUrl,
      chainId: 1,
      accounts: 'remote',
      // Only a hint: scripts/deploy.ts enforces that the Frame account equals this address.
      from: process.env.DEPLOYER_ADDRESS_MAINNET || undefined,
    },
    ethereumFork: {
      type: 'edr-simulated',
      chainType: 'l1',
      // Simulated fork: runs in-process against a snapshot of the live chain and
      // can never broadcast. Test accounts only — no real keys are read.
      forking: { url: configVariable('RPC_MAINNET') },
      chainId: 1,
      accounts: {
        mnemonic: 'test test test test test test test test test test test junk',
      },
    },
    sepolia: {
      type: 'http',
      chainType: 'l1',
      url: configVariable('RPC_SEPOLIA'),
      chainId: 11155111,
      accounts: [
        configVariable('PRIVATE_KEY_SEPOLIA_01'),
        configVariable('PRIVATE_KEY_SEPOLIA_02'),
        configVariable('PRIVATE_KEY_SEPOLIA_03'),
      ],
    },
    sepoliaFork: {
      type: 'edr-simulated',
      chainType: 'l1',
      // Simulated fork: runs in-process against a snapshot of the live chain and
      // can never broadcast. Test accounts only — no real keys are read.
      forking: { url: configVariable('RPC_SEPOLIA') },
      chainId: 11155111,
      accounts: {
        mnemonic: 'test test test test test test test test test test test junk',
      },
    },
    bnb: {
      type: 'http',
      chainType: 'l1',
      // Hardware-wallet signing: no private key is ever read. `url` is the signer
      // endpoint (Frame by default) and every transaction is signed on the device.
      url: hardwareSignerUrl,
      chainId: 56,
      accounts: 'remote',
      // Only a hint: scripts/deploy.ts enforces that the Frame account equals this address.
      from: process.env.DEPLOYER_ADDRESS_BNB || undefined,
    },
    bnbFork: {
      type: 'edr-simulated',
      chainType: 'l1',
      // Simulated fork: runs in-process against a snapshot of the live chain and
      // can never broadcast. Test accounts only — no real keys are read.
      forking: { url: configVariable('RPC_BNB') },
      chainId: 56,
      accounts: {
        mnemonic: 'test test test test test test test test test test test junk',
      },
    },
    bnbTestnet: {
      type: 'http',
      chainType: 'l1',
      url: configVariable('RPC_BNB_TESTNET'),
      chainId: 97,
      accounts: [
        configVariable('PRIVATE_KEY_BNB_TESTNET_01'),
        configVariable('PRIVATE_KEY_BNB_TESTNET_02'),
        configVariable('PRIVATE_KEY_BNB_TESTNET_03'),
      ],
    },
    bnbTestnetFork: {
      type: 'edr-simulated',
      chainType: 'l1',
      // Simulated fork: runs in-process against a snapshot of the live chain and
      // can never broadcast. Test accounts only — no real keys are read.
      forking: { url: configVariable('RPC_BNB_TESTNET') },
      chainId: 97,
      accounts: {
        mnemonic: 'test test test test test test test test test test test junk',
      },
    },
    polygon: {
      type: 'http',
      chainType: 'l1',
      // Hardware-wallet signing: no private key is ever read. `url` is the signer
      // endpoint (Frame by default) and every transaction is signed on the device.
      url: hardwareSignerUrl,
      chainId: 137,
      accounts: 'remote',
      // Only a hint: scripts/deploy.ts enforces that the Frame account equals this address.
      from: process.env.DEPLOYER_ADDRESS_POLYGON || undefined,
    },
    polygonFork: {
      type: 'edr-simulated',
      chainType: 'l1',
      // Simulated fork: runs in-process against a snapshot of the live chain and
      // can never broadcast. Test accounts only — no real keys are read.
      forking: { url: configVariable('RPC_POLYGON') },
      chainId: 137,
      accounts: {
        mnemonic: 'test test test test test test test test test test test junk',
      },
    },
    amoy: {
      type: 'http',
      chainType: 'l1',
      url: configVariable('RPC_AMOY'),
      chainId: 80002,
      accounts: [
        configVariable('PRIVATE_KEY_AMOY_01'),
        configVariable('PRIVATE_KEY_AMOY_02'),
        configVariable('PRIVATE_KEY_AMOY_03'),
      ],
    },
    amoyFork: {
      type: 'edr-simulated',
      chainType: 'l1',
      // Simulated fork: runs in-process against a snapshot of the live chain and
      // can never broadcast. Test accounts only — no real keys are read.
      forking: { url: configVariable('RPC_AMOY') },
      chainId: 80002,
      accounts: {
        mnemonic: 'test test test test test test test test test test test junk',
      },
    },
  },
  verify: {
    etherscan: {
      apiKey: configVariable('ETHERSCAN_API_KEY'),
    },
    sourcify: {
      enabled: true,
    },
  },
  paths: {
    sources: './contracts',
    tests: './test',
    cache: './cache',
    artifacts: './artifacts',
  },
  typechain: {
    outDir: './typechain-types',
  },
  test: {
    mocha: {
      timeout: 40000,
    },
  },
})
