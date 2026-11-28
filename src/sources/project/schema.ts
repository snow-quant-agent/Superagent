/**
 * The SQB project snapshot: what the code, the quality gates and the delivery state look like at one instant.
 * Pure types and parsers; no I/O, so every parser is testable against a fixture string.
 */
import { z } from 'zod'

const Commit = z.object({ sha: z.string(), at: z.string(), subject: z.string() })
export type Commit = z.infer<typeof Commit>

/** A `## BUG-xxx · title` entry of docs/KNOWN_BUGS.md, with the status normalized from its own table row. */
const Bug = z.object({
  id: z.string(),
  title: z.string(),
  status: z.enum(['fixed', 'open', 'doing', 'partial', 'unknown']),
  severity: z.string().optional(),
})
export type Bug = z.infer<typeof Bug>

/** One row of plan.yml: the only thing a person edits to steer what the digest calls progress. */
const Milestone = z.object({
  id: z.string(),
  title: z.string(),
  status: z.enum(['todo', 'doing', 'done', 'dropped']),
  note: z.string().optional(),
})
export type Milestone = z.infer<typeof Milestone>

const Dirty = z.object({
  modified: z.number().int(),
  added: z.number().int(),
  deleted: z.number().int(),
  renamed: z.number().int(),
  untracked: z.number().int(),
  total: z.number().int(),
})

/**
 * A measured fact, or explicitly unknown. Every optional field means "could not be measured": the report renders it as
 * `unknown` rather than as a healthy default, because a stale artefact read as a pass is the one failure mode that
 * makes a progress report worse than no report.
 */
export const Snapshot = z.object({
  takenAt: z.string(),
  repo: z.string(),
  git: z.object({
    branch: z.string(),
    upstream: z.string(),
    ahead: z.number().int(),
    behind: z.number().int(),
    dirty: Dirty,
    lastCommitAt: z.string().optional(),
    commits24h: z.array(Commit),
    commits7d: z.array(Commit),
    mergePrs: z.array(Commit),
  }),
  quality: z.object({
    unitPassed: z.number().int().optional(),
    wholeTotal: z.number().int().optional(),
    wholeFailures: z.number().int().optional(),
    ruff: z.string().optional(),
    contracts: z.string().optional(),
    source: z.string(),
  }),
  deploy: z.object({
    version: z.string().optional(),
    fileAt: z.string().optional(),
    ageDays: z.number().optional(),
  }),
  healthcheck: z.object({
    generatedAt: z.string().optional(),
    ageDays: z.number().optional(),
    pages: z.object({ total: z.number().int(), ok: z.number().int(), warn: z.number().int(), fail: z.number().int() }).optional(),
    endpoints: z.object({ total: z.number().int(), ok: z.number().int(), skip: z.number().int(), fail: z.number().int() }).optional(),
    failed: z.array(z.string()),
  }),
  bugs: z.object({
    total: z.number().int(),
    fixed: z.number().int(),
    doing: z.number().int(),
    open: z.array(Bug),
    partial: z.number().int(),
    unknown: z.number().int(),
  }),
  plan: z.object({ file: z.string().optional(), milestones: z.array(Milestone) }),
  engine: z.object({ reachable: z.boolean(), equity: z.number().optional(), updatedAt: z.string().optional() }),
})
export type Snapshot = z.infer<typeof Snapshot>

/** Reads the numeric part of a thousands-grouped cell such as `1 463 passed` or `2 235`. */
const count = (text: string | undefined): number | undefined => {
  const digits = text?.replace(/[^\d]/g, '')
  return digits ? Number(digits) : undefined
}

/** Normalizes the status text of a KNOWN_BUGS entry; `partial` is checked before `fixed` because `部分修复` contains `修复`. */
export function bugStatus(text: string): Bug['status'] {
  if (/部分/.test(text)) return 'partial'
  if (/已修复|已解决/.test(text)) return 'fixed'
  if (/修复中|进行中/.test(text)) return 'doing'
  if (/待修复|未修复|未解决/.test(text)) return 'open'
  return 'unknown'
}

/**
 * Parses `## BUG-001 · title` blocks. A heading may use `:` instead of `·` (BUG-022 does) and an entry may carry its
 * status in the heading only, so the table row wins and the heading text is the fallback.
 */
export function parseKnownBugs(markdown: string): Bug[] {
  const bugs: Bug[] = []
  for (const block of markdown.split(/^## /m).slice(1)) {
    const heading = /^(BUG-\d+)\s*[·:]\s*(.+)$/m.exec(block)
    if (!heading?.[1] || !heading[2]) continue
    const row = /\|\s*\*\*状态\*\*\s*\|\s*([^|]*)\|/m.exec(block)?.[1]?.trim()
    const severity = /\|\s*\*\*严重级\*\*\s*\|\s*([^|]*)\|/m.exec(block)?.[1]?.trim()
    const status = bugStatus(row ?? '') !== 'unknown' ? bugStatus(row ?? '') : bugStatus(heading[2])
    bugs.push({ id: heading[1], title: heading[2].trim(), status, ...severity ? { severity } : {} })
  }
  return bugs
}

/**
 * Reads the measured-gates table of docs/DEVOPS.md. These numbers are the document's claim, not a live run, so the
 * snapshot keeps `source` alongside them and the report says "基线" rather than "今天通过".
 */
export function parseDevops(markdown: string): Snapshot['quality'] {
  const unit = /`pytest tests\/unit`[^\n]*?\|\s*([\d\s\u00a0]+)\s*passed/m.exec(markdown)
  const whole = /`pytest`[^\n]*?\*\*(\d+)\s*failures?\*\*\s*of\s*([\d\s\u00a0]+)/m.exec(markdown)
  const ruff = /`ruff check \.`[^\n]*?\|\s*([^|\n]+?)\s*\|/m.exec(markdown)
  const contracts = /`lint-imports`[^\n]*?\|\s*([^|\n]+?)\s*\|/m.exec(markdown)
  return {
    ...count(unit?.[1]) !== undefined ? { unitPassed: count(unit?.[1]) } : {},
    ...count(whole?.[2]) !== undefined ? { wholeTotal: count(whole?.[2]) } : {},
    ...count(whole?.[1]) !== undefined ? { wholeFailures: count(whole?.[1]) } : {},
    ...ruff?.[1] ? { ruff: ruff[1].trim() } : {},
    ...contracts?.[1] ? { contracts: contracts[1].trim() } : {},
    source: 'docs/DEVOPS.md',
  }
}

/** Counts `git status --porcelain=v1` lines by their two-letter code; `??` is untracked and everything else is a change. */
export function parseGitStatus(porcelain: string): Snapshot['git']['dirty'] {
  const dirty = { modified: 0, added: 0, deleted: 0, renamed: 0, untracked: 0, total: 0 }
  for (const line of porcelain.split('\n')) {
    if (line.length < 3) continue
    const code = line.slice(0, 2)
    dirty.total += 1
    if (code === '??') { dirty.untracked += 1; continue }
    if (code.includes('R')) dirty.renamed += 1
    else if (code.includes('A')) dirty.added += 1
    else if (code.includes('D')) dirty.deleted += 1
    else if (code.includes('M')) dirty.modified += 1
  }
  return dirty
}

/**
 * Parses the YAML subset plan.yml uses — a `milestones:` list of flat `key: value` records — and JSON when the file is
 * `.json`. A hand-edited file deserves a loud failure, so an unknown key or a missing field throws instead of guessing.
 */
export function parsePlan(text: string, json = false): Milestone[] {
  if (json) {
    const value: unknown = JSON.parse(text)
    const list = Array.isArray(value) ? value : (value as { milestones?: unknown }).milestones
    return z.array(Milestone).parse(list)
  }
  const milestones: Milestone[] = []
  let current: Record<string, string> | undefined
  const flush = (): void => {
    if (!current) return
    milestones.push({ id: current.id ?? '', title: current.title ?? '', status: (current.status ?? 'todo') as Milestone['status'], ...current.note ? { note: current.note } : {} })
    current = undefined
  }
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+#.*$/, '').trimEnd()
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    if (/^\s*milestones:\s*$/.test(line)) continue
    const item = /^\s*-\s+(.*)$/.exec(line)
    if (item?.[1] !== undefined) {
      flush()
      current = {}
      const inline = /^([a-z]+):\s*(.*)$/.exec(item[1])
      if (!inline?.[1]) throw new Error(`plan.yml: a milestone needs a key on the same line: ${line.trim()}`)
      current[inline[1]] = unquote(inline[2] ?? '')
      continue
    }
    const field = /^\s{4,}([a-z]+):\s*(.*)$/.exec(line)
    if (field?.[1]) {
      if (!current) throw new Error(`plan.yml: a field outside a milestone: ${line.trim()}`)
      current[field[1]] = unquote(field[2] ?? '')
      continue
    }
    throw new Error(`plan.yml: unexpected line (only \`milestones:\` and its 4-space-indented fields are read): ${line.trim()}`)
  }
  flush()
  return z.array(Milestone).parse(milestones.filter(milestone => milestone.id !== ''))
}

const unquote = (value: string): string => value.replace(/^['"]|['"]$/g, '').trim()
