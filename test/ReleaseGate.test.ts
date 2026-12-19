import { expect } from 'chai'
import {
  decideReleaseGate,
  enforceReleaseGate,
  GateContext,
  GitState,
  isGateExempt,
  pickReleaseTag,
} from '../scripts/lib/releaseGate'
import { isLocalNetworkName } from '../scripts/lib/addressBook'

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
})
