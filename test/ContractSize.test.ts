import { expect } from 'chai'
import hre from 'hardhat'

// EIP-170: maximum size of deployed contract code, in bytes.
const EIP170_LIMIT = 24_576

// Contracts the project deploys. The suite fails if any of them is missing
// from the compiled artifacts, so a rename cannot silently drop a check.
const CORE_CONTRACTS = [
  'MyMultiSig',
  'MyMultiSigExtended',
  'MyMultiSigFactory',
  'MyMultiSigDeployer',
  'MyMultiSigExtendedDeployer',
  'MyMultiSigAdvancedDeployer',
  'SessionKeyModule',
]

// Sources under contracts/ that are not deployed by the project: mocks, Foundry
// tests, interfaces, and libraries (internal helpers inlined into callers).
const EXCLUDED_DIRS = ['contracts/mocks/', 'contracts/test/', 'contracts/interfaces/', 'contracts/libs/']

interface Entry {
  name: string
  size: number
}

const entries: Entry[] = []
const fullyQualifiedNames = await hre.artifacts.getAllFullyQualifiedNames()
for (const fqn of fullyQualifiedNames) {
  const sourcePath = fqn.slice(0, fqn.lastIndexOf(':')).replace(/^project\//, '')
  if (!sourcePath.startsWith('contracts/')) continue
  if (EXCLUDED_DIRS.some((dir) => sourcePath.startsWith(dir))) continue
  const artifact = await hre.artifacts.readArtifact(fqn)
  // Abstract contracts, interfaces and enum-only libraries have no runtime code.
  const hex = artifact.deployedBytecode.replace(/^0x/, '')
  if (hex.length === 0) continue
  entries.push({ name: artifact.contractName, size: hex.length / 2 })
}
entries.sort((a, b) => a.name.localeCompare(b.name))

describe(`Contract size (EIP-170 limit ${EIP170_LIMIT} bytes)`, function () {
  it('covers every deployed contract', function () {
    const names = entries.map((entry) => entry.name)
    for (const core of CORE_CONTRACTS) expect(names, `${core} artifact missing`).to.include(core)
  })

  for (const { name, size } of entries) {
    const left = EIP170_LIMIT - size
    const label = `${name}: ${size} bytes, ${left} bytes left under ${EIP170_LIMIT}`
    it(name, function () {
      console.log(`      ${label}`)
      expect(size, label).to.be.at.most(EIP170_LIMIT)
    })
  }
})
