import { expect } from 'chai'
import { keccak256 } from 'ethers'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { DeploymentRecord, isRecorded, readAddressBook, recordDeployment } from '../scripts/lib/addressBook'
import { buildMetadata, readSolcBuild } from '../scripts/lib/buildMetadata'

const ADDRESS_A = '0x5FbDB2315678afecb367f032d93F642f64180aa3'
const ADDRESS_B = '0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512'
const DEPLOYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'
const BLOCK_HASH = '0x' + 'ab'.repeat(32)
const SOLC = { version: '0.8.24', viaIR: true, evmVersion: 'cancun', optimizer: { enabled: true, runs: 100 } }

const record = (over: Partial<DeploymentRecord> = {}): DeploymentRecord => ({
  name: 'MyMultiSigFactory',
  address: ADDRESS_A,
  network: 'sepolia',
  chainId: 11155111,
  deployer: DEPLOYER,
  blockHash: BLOCK_HASH,
  blockNumber: 123,
  tag: 'v0.5.2',
  extra: { create2: true, build: buildMetadata('c0ffee', 'v0.5.2', SOLC, '0x6001600055') },
  ...over,
})

describe('Address book writes (offline)', () => {
  let dir: string
  let files: string[]
  const book = () => readAddressBook(files[0])
  const history = () => readAddressBook(files[1])

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'addressbook-'))
    files = [join(dir, 'book.json'), join(dir, 'history.json')]
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('writes a new entry with its build metadata and one history line', () => {
    expect(recordDeployment(record(), files)).to.equal('added')
    expect(book()).to.have.length(1)
    expect(history()).to.have.length(1)
    const [entry] = book()
    expect(entry).to.include({
      name: 'MyMultiSigFactory',
      address: ADDRESS_A,
      deployer: DEPLOYER,
      blockHash: BLOCK_HASH,
      blockNumber: 123,
      tag: 'v0.5.2',
    })
    expect(entry.extra.build).to.deep.include({ commit: 'c0ffee', tag: 'v0.5.2', solc: SOLC })
    expect(entry.extra.build.codeHash).to.match(/^0x[0-9a-f]{64}$/)
  })

  it('a re-run with the same address adds no duplicate and keeps the entry', () => {
    recordDeployment(record(), files)
    const before = readFileSync(files[0], 'utf8')
    const historyBefore = readFileSync(files[1], 'utf8')
    expect(recordDeployment(record({ address: ADDRESS_A.toLowerCase(), blockNumber: 999 }), files)).to.equal(
      'unchanged',
    )
    expect(readFileSync(files[0], 'utf8')).to.equal(before)
    expect(readFileSync(files[1], 'utf8')).to.equal(historyBefore)
  })

  it('interrupted run: each contract is recorded after its own deploy and a re-run keeps real deployer and block', () => {
    // Run 1 deploys the deployer and the factory, each recorded at once, then stops (smoke test).
    recordDeployment(record({ name: 'MyMultiSigDeployer', address: ADDRESS_B, blockNumber: 120 }), files)
    recordDeployment(record({ blockNumber: 121 }), files)
    // Run 2 finds both contracts on chain; the deploy step is skipped, the same records are offered again.
    expect(isRecorded('MyMultiSigFactory', 'sepolia', ADDRESS_A, files[0])).to.equal(true)
    expect(isRecorded('MyMultiSigDeployer', 'sepolia', ADDRESS_B, files[0])).to.equal(true)
    expect(recordDeployment(record({ blockNumber: 121 }), files)).to.equal('unchanged')
    expect(history()).to.have.length(2)
    for (const entry of book()) {
      expect(entry.deployer).to.equal(DEPLOYER)
      expect(entry.blockHash).to.equal(BLOCK_HASH)
      expect(entry.blockNumber).to.be.greaterThan(0)
    }
  })

  it('never writes an empty deployer, an empty block hash or block 0', () => {
    for (const bad of [{ deployer: '' }, { blockHash: '' }, { blockNumber: 0 }])
      expect(() => recordDeployment(record(bad), files), JSON.stringify(bad)).to.throw(/refusing to record/)
    expect(book()).to.deep.equal([])
    expect(history()).to.deep.equal([])
  })

  it('a different address replaces the current entry and appends to the history', () => {
    recordDeployment(record(), files)
    expect(recordDeployment(record({ address: ADDRESS_B }), files)).to.equal('added')
    expect(book().map((e) => e.address)).to.deep.equal([ADDRESS_B])
    expect(history()).to.have.length(2)
  })

  it('keeps entries of other contracts and networks', () => {
    recordDeployment(record(), files)
    recordDeployment(record({ network: 'amoy', chainId: 80002, address: ADDRESS_B }), files)
    expect(book()).to.have.length(2)
  })

  it('skips local and *Fork networks', () => {
    for (const network of ['hardhat', 'localhost', 'sepoliaFork'])
      expect(recordDeployment(record({ network }), files)).to.equal('skipped')
    expect(book()).to.deep.equal([])
  })

  it('does not touch an unrelated existing entry', () => {
    const legacy = [
      {
        name: 'MyMultiSigFactory',
        address: ADDRESS_B,
        network: 'ethereum',
        deployer: '',
        blockHash: '',
        blockNumber: 0,
        tag: '',
      },
    ]
    writeFileSync(files[0], JSON.stringify(legacy))
    writeFileSync(files[1], JSON.stringify(legacy))
    recordDeployment(record(), files)
    expect(book()).to.have.length(2)
    expect(book().find((e) => e.network === 'ethereum')).to.deep.equal(legacy[0])
  })
})

describe('Build metadata (offline)', () => {
  const settings = { optimizer: { enabled: true, runs: 100 }, viaIR: true, evmVersion: 'cancun' }

  it('reads the solc version and settings from a profile config', () => {
    const solidity = { profiles: { default: { compilers: [{ version: '0.8.24', settings }] } } }
    expect(readSolcBuild(solidity)).to.deep.equal(SOLC)
  })
  it('reads a flat compilers config', () => {
    expect(readSolcBuild({ compilers: [{ version: '0.8.24', settings }] })).to.deep.equal(SOLC)
  })
  it('reflects the config rather than fixed values', () => {
    const other = { version: '0.8.30', settings: { optimizer: { enabled: false, runs: 7 }, evmVersion: 'prague' } }
    expect(readSolcBuild({ compilers: [other] })).to.deep.equal({
      version: '0.8.30',
      viaIR: false,
      evmVersion: 'prague',
      optimizer: { enabled: false, runs: 7 },
    })
  })
  it('throws on an unreadable config', () => {
    expect(() => readSolcBuild({})).to.throw(/Cannot read the solc/)
  })
  it('hashes the runtime code and rejects empty code', () => {
    const m = buildMetadata('abc', 'v1.0.0', SOLC, '0x6001600055')
    expect(m.codeHash).to.equal(keccak256('0x6001600055'))
    expect(m).to.include({ commit: 'abc', tag: 'v1.0.0' })
    expect(() => buildMetadata('abc', 'v1.0.0', SOLC, '0x')).to.throw(/No runtime code/)
  })
})
