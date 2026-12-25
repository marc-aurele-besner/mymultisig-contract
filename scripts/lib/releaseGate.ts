import { execFileSync } from 'child_process'

// Release gate for live production deploys: the git working tree must be clean and HEAD must carry
// a release tag `vX.Y.Z`, so every live deploy maps to one tagged, reproducible build.

export const RELEASE_TAG = /^v(\d+)\.(\d+)\.(\d+)$/

export interface GitState {
  commit: string
  // Output lines of `git status --porcelain` (tracked changes and untracked files).
  dirtyFiles: string[]
  // Every tag pointing at HEAD.
  tagsAtHead: string[]
}

export interface GateContext {
  dryRun: boolean
  simulated: boolean
  chainId: number
  networkName: string
  localChainIds: ReadonlySet<number>
  isLocalNetworkName: (name: string) => boolean
  // Repo-relative paths whose changes do not make the tree dirty (the address book files a deploy
  // itself writes). Any other change, tracked or untracked, still fails a live run.
  allowedChanges?: readonly string[]
}

export interface GateDecision {
  // true when the gate does not apply to this run.
  skipped: boolean
  ok: boolean
  commit: string
  tag: string
  // Why the gate failed, or a warning for a skipped gate that would have failed.
  messages: string[]
}

// Dry runs, the simulated hardhat network, local chains and every *Fork network never broadcast, so
// they do not need a release.
export function isGateExempt(ctx: GateContext): boolean {
  return ctx.dryRun || ctx.simulated || ctx.localChainIds.has(ctx.chainId) || ctx.isLocalNetworkName(ctx.networkName)
}

// Highest `vX.Y.Z` tag among `tags`, or '' when there is none.
export function pickReleaseTag(tags: string[]): string {
  const releases = tags
    .map((tag) => ({ tag, match: RELEASE_TAG.exec(tag) }))
    .filter((t): t is { tag: string; match: RegExpExecArray } => t.match !== null)
    .map(({ tag, match }) => ({ tag, parts: match.slice(1).map(Number) }))
  releases.sort((a, b) => {
    for (let i = 0; i < 3; i++) if (a.parts[i] !== b.parts[i]) return b.parts[i] - a.parts[i]
    return 0
  })
  return releases[0]?.tag ?? ''
}

export function decideReleaseGate(exempt: boolean, git: GitState): GateDecision {
  const messages: string[] = []
  const tag = pickReleaseTag(git.tagsAtHead)
  if (git.dirtyFiles.length > 0) {
    const shown = git.dirtyFiles.slice(0, 10).join('\n    ')
    const more = git.dirtyFiles.length > 10 ? `\n    ... and ${git.dirtyFiles.length - 10} more` : ''
    messages.push(`the git working tree is not clean (commit or stash first):\n    ${shown}${more}`)
  }
  if (!tag) {
    const found = git.tagsAtHead.length > 0 ? ` (tags at HEAD: ${git.tagsAtHead.join(', ')})` : ''
    messages.push(`HEAD ${git.commit.slice(0, 12)} has no release tag vX.Y.Z${found}: check out the tagged release`)
  }
  return { skipped: exempt, ok: exempt || messages.length === 0, commit: git.commit, tag, messages }
}

// Drops the `git status --porcelain` lines that only touch an allowed path. Renames and quoted
// paths never match, so they stay dirty.
export function filterAllowedChanges(dirtyFiles: string[], allowed: readonly string[] = []): string[] {
  return dirtyFiles.filter((line) => !allowed.includes(line.slice(3)))
}

// Not trimmed: the first `git status --porcelain` line starts with a significant space (` M path`).
const git = (args: string[]) => execFileSync('git', args, { encoding: 'utf8' })
const lines = (text: string) => text.split('\n').filter((l) => l.length > 0)

export function readGitState(): GitState {
  return {
    commit: git(['rev-parse', 'HEAD']).trim(),
    dirtyFiles: lines(git(['status', '--porcelain', '--untracked-files=normal'])),
    tagsAtHead: lines(git(['tag', '--points-at', 'HEAD'])),
  }
}

// Reads git and applies the gate. Throws with a clear message when a live run is not on a clean
// release tag; for an exempt run it only returns the decision (with warnings in `messages`).
export function enforceReleaseGate(ctx: GateContext, readState: () => GitState = readGitState): GateDecision {
  const exempt = isGateExempt(ctx)
  let state: GitState
  try {
    state = readState()
  } catch (error: any) {
    if (exempt)
      return {
        skipped: true,
        ok: true,
        commit: '',
        tag: '',
        messages: [`git state unavailable: ${error?.message ?? error}`],
      }
    throw new Error(`Release gate: cannot read the git state (${error?.message ?? error})`)
  }
  const decision = decideReleaseGate(exempt, {
    ...state,
    dirtyFiles: filterAllowedChanges(state.dirtyFiles, ctx.allowedChanges),
  })
  if (!decision.ok) throw new Error(`Release gate: refusing a live deploy, ${decision.messages.join('\n  and ')}`)
  return decision
}
