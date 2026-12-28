import { keccak256 } from 'ethers'

// Build metadata recorded with every production deploy in the address book.

export interface SolcBuild {
  version: string
  viaIR: boolean
  evmVersion: string
  optimizer: { enabled: boolean; runs: number }
}

export interface BuildMetadata {
  commit: string
  tag: string
  solc: SolcBuild
  // keccak256 of the runtime code read from the chain.
  codeHash: string
}

// Reads the compiler version and settings from the resolved hardhat `solidity` config, whichever
// shape it has (build profiles, or a flat `compilers` list). Nothing is hard-coded: an unreadable
// config throws instead of recording a guess.
export function readSolcBuild(solidity: any, profile = 'default'): SolcBuild {
  const compilers: any[] | undefined = solidity?.profiles?.[profile]?.compilers ?? solidity?.compilers
  const compiler = compilers?.[0]
  const settings = compiler?.settings
  if (!compiler?.version || !settings)
    throw new Error('Cannot read the solc version and settings from the hardhat config')
  return {
    version: String(compiler.version),
    viaIR: settings.viaIR === true,
    evmVersion: String(settings.evmVersion ?? 'default'),
    optimizer: { enabled: settings.optimizer?.enabled === true, runs: Number(settings.optimizer?.runs ?? 200) },
  }
}

export function buildMetadata(commit: string, tag: string, solc: SolcBuild, onChainCode: string): BuildMetadata {
  if (!onChainCode || onChainCode === '0x') throw new Error('No runtime code to hash')
  return { commit, tag, solc, codeHash: keccak256(onChainCode) }
}
