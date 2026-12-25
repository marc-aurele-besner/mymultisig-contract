// Extended-wallet deployment constants. Held in a dedicated file so
// `constants/index.ts` (the npm-published artifact) keeps a stable shape
// for downstream consumers.
//
// `FACTORY_SALT` and `CANONICAL_CREATE2_DEPLOYER` support the CREATE2
// deployment story: wallet addresses are deterministic given the deployer
// addresses, so deploying the factory + deployer set at the same addresses
// on every chain (factory deployed with `FACTORY_SALT`, each deployer with a
// salt derived from it, all through the canonical CREATE2 deployer; see
// `scripts/deployProduction.ts`) makes `createDeterministicMultiSig` /
// `createDeterministicMyMultiSigExtended` / `createDeterministicMyMultiSigAdvanced`
// yield the same wallet address on every chain for the same creator, salt
// and constructor arguments.
//
// `ENTRY_POINT_V07_ADDRESS` is the canonical EntryPoint v0.7 address,
// which is identical on every chain. Active as of v0.5.0.
import { getBytes, hexlify, zeroPadValue } from 'ethers'

// 32-byte salt for the v0.5.0+ factory deploy, and the base of the deployers'
// salts. The salt itself becomes part of the addresses on every chain, so
// changing it requires re-deploying the factory and deployers across all chains.
const SALT_SEED = Buffer.from(hexlify(Buffer.from('mymultisig.app/v0.5.0')).slice(2).slice(0, 60), 'hex')

export default {
  FACTORY_SALT: getBytes(zeroPadValue(SALT_SEED, 32)),
  // Arachnid's deterministic deployment proxy (not an OpenZeppelin contract):
  // the canonical minimal CREATE2 deployer, present at this address on every
  // major EVM chain. See https://github.com/Arachnid/deterministic-deployment-proxy
  CANONICAL_CREATE2_DEPLOYER: '0x4e59b44847b379578588920cA78FbF26c0B4956C',
  // EntryPoint v0.7 canonical address — same on every chain.
  ENTRY_POINT_V07_ADDRESS: '0x0000000071727De22E5E9d8BDe0dFeC0CEB6a7d7'.toLowerCase(),
  // Default chain-agnostic key for tests; production deployments
  // generate a fresh random 32-byte value with `hexlify(crypto.randomBytes(32))`.
  CHAIN_AGNOSTIC_KEY_DEFAULT: getBytes(
    zeroPadValue(
      Buffer.from(hexlify(Buffer.from('mymultisig.app/v0.5.0/chain-agnostic-key')).slice(2).slice(0, 60), 'hex'),
      32,
    ),
  ),
}
