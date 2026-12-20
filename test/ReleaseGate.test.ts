import { expect } from 'chai'
import {
  decideReleaseGate,
  enforceReleaseGate,
  GateContext,
  GitState,
  isGateExempt,
  pickReleaseTag,
  readGitState,
} from '../scripts/lib/releaseGate'
import { execFileSync } from 'child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ADDRESS_BOOK_FILES, isLocalNetworkName, recordDeployment } from '../scripts/lib/addressBook'

const COMMIT = '0123456789abcdef0123456789abcdef01234567'
const clean = (tagsAtHead: string[]): GitState => ({ commit: COMMIT, dirtyFiles: [], tagsAtHead })
const live: GateContext = {
  dryRun: false,
  simulated: false,
  chainId: 1,
  networkName: 'ethereum',
  localChainIds: new Set([31337, 9999]),
  isLocalNetworkName,
}

describe('Release gate (offline)', () => {
  describe('pickReleaseTag', () => {
    it('keeps only vX.Y.Z tags and returns the highest', () => {
      expect(pickReleaseTag(['v0.5.2', 'v0.10.0', 'v0.9.9', 'latest', 'v1.0', 'v1.0.0-rc1', '0.5.2'])).to.equal(
        'v0.10.0',
      )
    })
    it('returns an empty string without a release tag', () => {
      expect(pickReleaseTag([])).to.equal('')
      expect(pickReleaseTag(['nightly', 'v1.2'])).to.equal('')
    })
  })

  describe('decision on a live run', () => {
    it('passes on a clean tree with a release tag', () => {
      const d = decideReleaseGate(false, clean(['v0.5.2']))
      expect(d.ok).to.equal(true)
      expect(d.skipped).to.equal(false)
      expect(d.tag).to.equal('v0.5.2')
      expect(d.commit).to.equal(COMMIT)
    })
    it('fails on a dirty tree even when tagged', () => {
      const d = decideReleaseGate(false, {
        ...clean(['v0.5.2']),
        dirtyFiles: [' M scripts/deployProduction.ts', '?? notes.txt'],
      })
      expect(d.ok).to.equal(false)
      expect(d.messages.join('\n')).to.contain('not clean').and.contain('scripts/deployProduction.ts')
    })
    it('fails when HEAD has no release tag', () => {
      const d = decideReleaseGate(false, clean([]))
      expect(d.ok).to.equal(false)
      expect(d.messages.join('\n')).to.contain('no release tag vX.Y.Z')
    })
    it('fails when HEAD only has non release tags', () => {
      const d = decideReleaseGate(false, clean(['nightly']))
      expect(d.ok).to.equal(false)
      expect(d.messages.join('\n')).to.contain('nightly')
    })
    it('reports every problem at once', () => {
      const d = decideReleaseGate(false, { ...clean([]), dirtyFiles: [' M a.ts'] })
      expect(d.messages).to.have.length(2)
    })
  })

  describe('which runs skip the gate', () => {
    it('dry runs skip it', () => expect(isGateExempt({ ...live, dryRun: true })).to.equal(true))
    it('the simulated network skips it', () => expect(isGateExempt({ ...live, simulated: true })).to.equal(true))
    it('local chain ids skip it', () => {
      expect(isGateExempt({ ...live, chainId: 31337 })).to.equal(true)
      expect(isGateExempt({ ...live, chainId: 9999 })).to.equal(true)
    })
    it('local and *Fork network names skip it', () => {
      for (const networkName of ['hardhat', 'localhost', 'anvil', 'ethereumFork', 'sepoliaFork', 'amoyFork'])
        expect(isGateExempt({ ...live, networkName }), networkName).to.equal(true)
    })
    it('a live network does not skip it', () => {
      for (const networkName of ['ethereum', 'sepolia', 'bnb', 'bnbTestnet', 'polygon', 'amoy'])
        expect(isGateExempt({ ...live, networkName }), networkName).to.equal(false)
    })
  })

  describe('enforceReleaseGate', () => {
    it('returns the tag and commit for a clean tagged live run', () => {
      const d = enforceReleaseGate(live, () => clean(['v1.2.3']))
      expect(d).to.include({ ok: true, skipped: false, tag: 'v1.2.3', commit: COMMIT })
    })
    it('throws for a dirty live run', () => {
      expect(() => enforceReleaseGate(live, () => ({ ...clean(['v1.2.3']), dirtyFiles: [' M x'] }))).to.throw(
        /Release gate.*not clean/s,
      )
    })
    it('throws for an untagged live run', () => {
      expect(() => enforceReleaseGate(live, () => clean([]))).to.throw(/Release gate.*no release tag/s)
    })
    it('throws when git cannot be read on a live run', () => {
      expect(() =>
        enforceReleaseGate(live, () => {
          throw new Error('not a git repository')
        }),
      ).to.throw(/cannot read the git state/)
    })
    it('lets a dirty untagged tree through on a dry run and a fork network', () => {
      const dirtyUntagged = () => ({ ...clean([]), dirtyFiles: [' M x'] })
      for (const ctx of [
        { ...live, dryRun: true },
        { ...live, networkName: 'ethereumFork', simulated: true, dryRun: true },
        { ...live, networkName: 'sepoliaFork' },
      ]) {
        const d = enforceReleaseGate(ctx, dirtyUntagged)
        expect(d.ok).to.equal(true)
        expect(d.skipped).to.equal(true)
        expect(d.messages).to.not.be.empty
      }
    })
    it('does not even need git on a skipped run', () => {
      const d = enforceReleaseGate({ ...live, dryRun: true }, () => {
        throw new Error('no git')
      })
      expect(d.ok).to.equal(true)
    })
  })

  describe('address book files', () => {
    const ctx: GateContext = { ...live, allowedChanges: ADDRESS_BOOK_FILES }
    const tagged = (dirtyFiles: string[]): GitState => ({ commit: COMMIT, dirtyFiles, tagsAtHead: ['v1.2.3'] })

    it('passes a tagged tree whose only changes are the two address book files', () => {
      const d = enforceReleaseGate(ctx, () =>
        tagged([` M ${ADDRESS_BOOK_FILES[0]}`, `M  ${ADDRESS_BOOK_FILES[1]}`, `?? ${ADDRESS_BOOK_FILES[0]}`]),
      )
      expect(d).to.include({ ok: true, skipped: false, tag: 'v1.2.3' })
    })
    it('still refuses any other modified or untracked file', () => {
      for (const other of [' M contracts/MyMultiSig.sol', '?? notes.txt', ' M sub/contractsAddressDeployed.json'])
        expect(() => enforceReleaseGate(ctx, () => tagged([` M ${ADDRESS_BOOK_FILES[0]}`, other])), other).to.throw(
          /not clean/,
        )
    })
    it('refuses a renamed address book file', () => {
      expect(() => enforceReleaseGate(ctx, () => tagged([`R  old.json -> ${ADDRESS_BOOK_FILES[0]}`]))).to.throw(
        /not clean/,
      )
    })
    it('without the allow-list the address book files count as dirty', () => {
      expect(() => enforceReleaseGate(live, () => tagged([` M ${ADDRESS_BOOK_FILES[0]}`]))).to.throw(/not clean/)
    })

    describe('in a real git repo', () => {
      let dir: string
      let previous: string
      const git = (...args: string[]) =>
        execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir })
      // Real git status; the tag is injected so no tag is ever created.
      const gate = () => enforceReleaseGate(ctx, () => ({ ...readGitState(), tagsAtHead: ['v1.2.3'] }))

      beforeEach(() => {
        previous = process.cwd()
        dir = mkdtempSync(join(tmpdir(), 'release-gate-'))
        git('init', '-q')
        for (const f of ADDRESS_BOOK_FILES) writeFileSync(join(dir, f), '[]\n')
        git('add', '.')
        git('commit', '-q', '-m', 'init')
        process.chdir(dir)
      })
      afterEach(() => {
        process.chdir(previous)
        rmSync(dir, { recursive: true, force: true })
      })

      it('passes again after a deploy wrote the address book, and still refuses other changes', () => {
        expect(gate().ok).to.equal(true)
        const outcome = recordDeployment({
          name: 'MyMultiSigFactory',
          address: '0x5FbDB2315678afecb367f032d93F642f64180aa3',
          network: 'sepolia',
          chainId: 11155111,
          deployer: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
          blockHash: '0x' + 'ab'.repeat(32),
          blockNumber: 1,
          tag: 'v1.2.3',
          extra: {},
        })
        expect(outcome).to.equal('added')
        expect(readGitState().dirtyFiles).to.have.length(2)
        expect(gate().ok).to.equal(true)
        writeFileSync(join(dir, 'stray.txt'), 'x')
        expect(() => gate()).to.throw(/not clean/)
      })
    })
  })
})
