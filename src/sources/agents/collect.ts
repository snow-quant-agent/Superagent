/**
 * Reads the machine's other AI Session stores, read-only: Claude transcripts, ZCode's task index and DeepSeek Harness
 * Session caches. Nothing here writes, deletes or launches anything; a finding is evidence, and a person decides.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import * as zlib from 'node:zlib'
import { claudeRecent, dshOpen, zcodeExcerpt, zcodeOpen, zcodeReportable, ZcodeTask, type Origin, type SessionFinding } from './schema.ts'

const exec = promisify(execFile)
/** Bytes read from the end of a Claude transcript; the newest messages are what decide whether a Session is open. */
const TAIL_BYTES = 64 * 1024

/** The `origin` a Session's header records; `subagent` marks a delegate, which nothing outside its parent may prompt. */
const sessionOrigin = async (file: string): Promise<string | undefined> => {
  try {
    const decoder = (zlib as unknown as { zstdDecompressSync?: (data: Buffer) => Buffer }).zstdDecompressSync
    if (!decoder) return undefined
    const text = decoder(await readFile(file)).toString('utf8')
    const first = text.slice(0, text.indexOf('\n'))
    return (JSON.parse(first) as { origin?: string }).origin
  } catch { return undefined }
}

const digest = (text: string): string => createHash('sha1').update(text).digest('hex').slice(0, 12)
const iso = (milliseconds: number): string => new Date(milliseconds).toISOString()

/** Reads the last `bytes` of a file without loading the whole transcript, which can be hundreds of megabytes. */
async function tail(path: string, bytes = TAIL_BYTES): Promise<string> {
  const info = await stat(path)
  const start = Math.max(0, info.size - bytes)
  const handle = await (await import('node:fs/promises')).open(path, 'r')
  try {
    const buffer = Buffer.alloc(Math.min(bytes, info.size))
    await handle.read(buffer, 0, buffer.length, start)
    return buffer.toString('utf8')
  } finally {
    await handle.close()
  }
}

export interface ScanInput {
  claudeRoot: string
  zcodeDb: string
  dshHome: string
  now: Date
  /** Sessions modified before this many hours ago are ignored: the finding is about work still in flight. */
  lookbackHours: number
  /** Session ids never reported, such as this agent's own Sessions and the current conversation. */
  exclude: readonly string[]
  /** Stores to read; omitted reads every store. */
  origins?: readonly Origin[]
}

// A lookback of zero or less means no limit, which is what a manual scan uses: it is an explicit request to see everything.
const recent = (at: number, input: ScanInput): boolean => input.lookbackHours <= 0 || input.now.getTime() - at <= input.lookbackHours * 3_600_000
const excluded = (input: ScanInput, id: string): boolean =>
  input.exclude.includes(id) || id.startsWith('worker-') || id.startsWith('orchestrator-')

/** Claude Sessions: one `projects/<encoded cwd>/<uuid>.jsonl` per Session; open when the newest record is a person's message. */
export async function scanClaude(input: ScanInput & { claudeRoot: string }): Promise<SessionFinding[]> {
  const root = join(input.claudeRoot, 'projects')
  const projects = await readdir(root, { withFileTypes: true }).catch(() => [])
  const findings: SessionFinding[] = []
  for (const project of projects) {
    if (!project.isDirectory()) continue
    const dir = join(root, project.name)
    const files = await readdir(dir).catch(() => [])
    for (const name of files) {
      if (!name.endsWith('.jsonl')) continue
      const path = join(dir, name)
      const info = await stat(path).catch(() => undefined)
      if (!info || !recent(info.mtimeMs, input)) continue
      const sessionId = name.slice(0, -'.jsonl'.length)
      if (excluded(input, sessionId)) continue
      const turns = claudeRecent(await tail(path), 6)
      const [last, before] = turns
      if (!last) continue
      const at = last.at ?? iso(info.mtimeMs)
      findings.push({ origin: 'claude', sessionId, cwd: project.name.replace(/^-/, '/').replaceAll('-', '/'),
        lastAt: at, request: last.text, ...before?.kind === 'assistant' ? { lastReply: before.text } : {},
        excerpt: turns.slice().reverse().map(record => `${record.kind === 'user' ? '人' : 'AI'}：${record.text}`).join(' / ').slice(0, 900),
        open: last.kind === 'user',
        reason: last.kind === 'user' ? '最后一条是你发的话，Claude 没有回' : '最后一条是 Claude 的回复',
        revision: `${at}:${digest(last.text)}` })
    }
  }
  return findings
}

/** ZCode Sessions: its own task index; open when the task is not completed or is waiting for a handoff. */
export async function scanZcode(input: ScanInput & { zcodeDb: string }): Promise<SessionFinding[]> {
  const query = 'select task_id, title, task_status, cli_last_outcome, handoff_pending, workspace_path, searchable_text, root_path, created_at, updated_at, archived from tasks where deleted = 0 order by updated_at desc limit 200'
  const { stdout } = await exec('sqlite3', ['-json', input.zcodeDb, query], { timeout: 20_000, maxBuffer: 16 * 1024 * 1024 })
  const rows = stdout.trim() ? JSON.parse(stdout) as unknown[] : []
  return rows.flatMap((row): SessionFinding[] => {
    const parsed = ZcodeTask.safeParse(row)
    if (!parsed.success) return []
    const task = parsed.data
    if (!zcodeReportable(task) || !recent(task.updated_at, input) || excluded(input, task.task_id)) return []
    const state = zcodeOpen(task)
    const excerpt = zcodeExcerpt(task.searchable_text)
    const cwd = task.root_path || task.workspace_path
    return [{ origin: 'zcode', sessionId: task.task_id, ...task.title ? { title: task.title } : {},
      ...cwd ? { cwd } : {}, ...excerpt ? { request: task.title || excerpt.slice(0, 200), excerpt } : {},
      lastAt: iso(task.updated_at), open: state.open, reason: state.reason, revision: String(task.updated_at) }]
  })
}

/** DSH Sessions: one directory per Session plus the projection cache that records its title and turn boundary. */
export async function scanDsh(input: ScanInput & { dshHome: string }): Promise<SessionFinding[]> {
  const sessionsRoot = join(input.dshHome, 'sessions')
  const cacheRoot = join(input.dshHome, 'storages/session_projcache/sessions')
  const workspaces = await readdir(sessionsRoot, { withFileTypes: true }).catch(() => [])
  const findings: SessionFinding[] = []
  for (const workspace of workspaces) {
    if (!workspace.isDirectory()) continue
    const entries = await readdir(join(sessionsRoot, workspace.name), { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isDirectory() || excluded(input, entry.name)) continue
      const sessionId = entry.name
      const dir = join(sessionsRoot, workspace.name, sessionId)
      // The Session's own file is what moves when it is used; the directory's mtime stays at creation.
      const files = await readdir(dir).catch(() => [])
      const stamps = await Promise.all(files.filter(name => name.startsWith('session')).map(name => stat(join(dir, name)).then(info => info.mtimeMs).catch(() => 0)))
      const lastMs = Math.max(0, ...stamps)
      if (!lastMs || !recent(lastMs, input)) continue
      const cached = JSON.parse(await readFile(join(cacheRoot, `${sessionId}.json`), 'utf8').catch(() => '{}')) as {
        record?: { rows?: Record<string, { val?: unknown }> }
      }
      const rows = cached.record?.rows ?? {}
      // A subagent Session is a delegate of another Session: DSH refuses to prompt it from outside ("use subagent
      // delivery"), so it is not a conversation a person can continue and never becomes work here.
      const title = (rows.title?.val ?? undefined) as string | undefined
      const stats = rows.sessionStats?.val as { openStep?: unknown } | undefined
      const outline = rows.turnOutline?.val as { turns?: { prompt?: string; response?: string }[] } | undefined
      const state = dshOpen(outline, stats?.openStep)
      // A delegate Session cannot be prompted from outside, so it is not work a person can pick up.
      if (state.open) {
        const newest = files.filter(name => name.startsWith('session')).sort().at(-1)
        if (newest && await sessionOrigin(join(dir, newest)) === 'subagent') continue
      }
      const boundary = rows.turnBoundary?.val as { openTurnStartSeq?: number | null } | undefined
      const lastTurn = outline?.turns?.at(-1)
      const request = lastTurn?.prompt?.replace(/\s+/g, ' ').trim()
      const excerpt = lastTurn ? `人：${(lastTurn.prompt ?? '').trim()}${lastTurn.response ? ` / AI：${lastTurn.response.trim()}` : ' / AI：（没有回答）'}`.slice(0, 900) : undefined
      findings.push({ origin: 'dsh', sessionId, ...title ? { title } : {}, lastAt: iso(lastMs), open: state.open,
        ...request ? { request } : {}, ...excerpt ? { excerpt } : {}, reason: state.reason,
        revision: `${String(boundary?.openTurnStartSeq ?? 0)}:${String(lastMs)}` })
    }
  }
  return findings
}

/** Every Session on the machine that the stores can see, newest first. */
export async function collectSessions(input: ScanInput): Promise<SessionFinding[]> {
  const wanted = (origin: Origin): boolean => !input.origins || input.origins.includes(origin)
  const [claude, zcode, dsh] = await Promise.all([
    wanted('claude') ? scanClaude(input).catch((): SessionFinding[] => []) : [],
    wanted('zcode') ? scanZcode(input).catch((): SessionFinding[] => []) : [],
    wanted('dsh') ? scanDsh(input).catch((): SessionFinding[] => []) : [],
  ])
  return [...claude, ...zcode, ...dsh].sort((left, right) => right.lastAt.localeCompare(left.lastAt))
}
