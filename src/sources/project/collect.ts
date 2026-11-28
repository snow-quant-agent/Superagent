/**
 * Read-only collection of the SQB project snapshot. Every command here is a whitelisted read: this module never writes,
 * never runs the test suite and never touches the engine's data files. Anything that writes is a defect in this file.
 */
import { execFile } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Snapshot, parseDevops, parseGitStatus, parseKnownBugs, parsePlan, type Bug, type Commit, type Milestone } from './schema.ts'

const exec = promisify(execFile)
const TIMEOUT_MS = 30_000
/** Field separator of `--pretty=format`, chosen because a commit subject cannot contain a unit separator. */
const FS = '\u001f'

const git = async (repo: string, args: readonly string[]): Promise<string> => {
  const { stdout } = await exec('git', ['-C', repo, ...args], { timeout: TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 })
  return stdout
}
/** Reads a file, returning undefined instead of throwing so one missing artefact leaves one unknown field, not a lost snapshot. */
const read = async (path: string): Promise<string | undefined> => {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return undefined
  }
}
const days = (from: number, to: number): number => Math.floor((to - from) / 86_400_000)

/** Parses `%h\u001f%aI\u001f%s` lines into commits. */
export function parseLog(stdout: string): Commit[] {
  return stdout.split('\n').flatMap(line => {
    const [sha, at, subject] = line.split(FS)
    return sha && at && subject ? [{ sha, at, subject }] : []
  })
}

export interface CollectInput {
  /** Absolute path of the SQB checkout; read in place, never cloned. */
  repo: string
  /** Absolute path of plan.yml; the only file outside the checkout that steers the report. */
  planFile?: string
  /** Engine base URL; the equity line is background detail, so an unreachable engine does not fail the snapshot. */
  engineUrl?: string
  now?: Date
}

/** Collects the snapshot. Every section degrades to `undefined` facts rather than failing the whole collection. */
export async function collect(input: CollectInput): Promise<Snapshot> {
  const now = input.now ?? new Date()
  const { repo } = input
  const since = (hours: number): string => new Date(now.getTime() - hours * 3_600_000).toISOString()

  const branch = (await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()
  const upstream = (await git(repo, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']).catch(() => '')).trim()
  const counts = upstream ? (await git(repo, ['rev-list', '--left-right', '--count', `${upstream}...HEAD`]).catch(() => '0\t0')).trim().split(/\s+/) : ['0', '0']
  const log = async (sinceHours: number): Promise<Commit[]> =>
    parseLog(await git(repo, ['log', `--since=${since(sinceHours)}`, `--pretty=format:%h${FS}%aI${FS}%s`]).catch(() => ''))
  const porcelain = await git(repo, ['status', '--porcelain=v1']).catch(() => '')
  const lastCommitAt = (await git(repo, ['log', '-1', '--format=%aI']).catch(() => '')).trim()
  const mergePrs = parseLog(await git(repo, ['log', '--merges', '--grep=Merge pull request', '-n', '10', `--pretty=format:%h${FS}%aI${FS}%s`]).catch(() => ''))

  const [deployText, deployStat, healthText, bugsText, devopsText, planText] = await Promise.all([
    read(join(repo, 'prod/.deploy-state')),
    stat(join(repo, 'prod/.deploy-state')).catch(() => undefined),
    read(join(repo, 'prod/data/healthcheck/latest.json')),
    read(join(repo, 'docs/KNOWN_BUGS.md')),
    read(join(repo, 'docs/DEVOPS.md')),
    input.planFile ? read(input.planFile) : undefined,
  ])

  const health = ((): Snapshot['healthcheck'] => {
    const empty: Snapshot['healthcheck'] = { failed: [] }
    if (!healthText) return empty
    try {
      const value = JSON.parse(healthText) as {
        generatedAt?: string
        summary?: { pages?: Snapshot['healthcheck']['pages']; endpoints?: Snapshot['healthcheck']['endpoints'] }
        endpoints?: { path?: string; state?: string }[]
      }
      const generatedAt = value.generatedAt
      const at = generatedAt ? Date.parse(generatedAt) : Number.NaN
      return {
        ...generatedAt ? { generatedAt } : {},
        ...Number.isFinite(at) ? { ageDays: days(at, now.getTime()) } : {},
        ...value.summary?.pages ? { pages: value.summary.pages } : {},
        ...value.summary?.endpoints ? { endpoints: value.summary.endpoints } : {},
        failed: (value.endpoints ?? []).filter(entry => entry.state === 'fail').flatMap(entry => entry.path ? [entry.path] : []),
      }
    } catch {
      return empty
    }
  })()

  const bugs: Bug[] = bugsText ? parseKnownBugs(bugsText) : []
  const milestones: Milestone[] = planText ? parsePlan(planText, input.planFile?.endsWith('.json')) : []

  const engine = await (async (): Promise<Snapshot['engine']> => {
    if (!input.engineUrl) return { reachable: false }
    try {
      const response = await fetch(`${input.engineUrl.replace(/\/$/, '')}/api/state`, { signal: AbortSignal.timeout(2_500) })
      const value = await response.json() as { equity?: number; last_update?: string }
      return { reachable: true, ...typeof value.equity === 'number' ? { equity: value.equity } : {}, ...value.last_update ? { updatedAt: value.last_update } : {} }
    } catch {
      return { reachable: false }
    }
  })()

  return Snapshot.parse({
    takenAt: now.toISOString(),
    repo,
    git: {
      branch,
      upstream,
      ahead: Number(counts[1] ?? 0) || 0,
      behind: Number(counts[0] ?? 0) || 0,
      dirty: parseGitStatus(porcelain),
      ...lastCommitAt ? { lastCommitAt } : {},
      commits24h: await log(24),
      commits7d: await log(24 * 7),
      mergePrs,
    },
    quality: devopsText ? parseDevops(devopsText) : { source: 'docs/DEVOPS.md (missing)' },
    deploy: {
      ...deployText?.trim() ? { version: deployText.trim().split('\n')[0] } : {},
      ...deployStat ? { fileAt: deployStat.mtime.toISOString(), ageDays: days(deployStat.mtime.getTime(), now.getTime()) } : {},
    },
    healthcheck: health,
    bugs: {
      total: bugs.length,
      fixed: bugs.filter(bug => bug.status === 'fixed').length,
      doing: bugs.filter(bug => bug.status === 'doing').length,
      open: bugs.filter(bug => bug.status === 'open'),
      partial: bugs.filter(bug => bug.status === 'partial').length,
      unknown: bugs.filter(bug => bug.status === 'unknown').length,
    },
    plan: { ...input.planFile ? { file: input.planFile } : {}, milestones },
    engine,
  })
}
