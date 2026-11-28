/**
 * The machine's other AI Sessions as a Source: Claude, ZCode and other DeepSeek Harness Sessions. A Session whose last
 * request never got an answer is reported as a Trigger on its own Thread, so an assessment can decide whether to pick it
 * up. Read-only: this Source only reads the stores and never launches or answers anything itself.
 */
import type { Context } from '@deepseek-ai/cordis'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { z } from 'zod'
import type { Trigger } from '../core/index.ts'
import { record } from '../kv.ts'
import { collectSessions } from './agents/collect.ts'
import { renderScanIndex, renderSessionRecord, sessionFileName, type ScanSummary } from './agents/report.ts'
import { findingId, type SessionFinding } from './agents/schema.ts'
import { sourceContext, type Health, type SourceContext } from './host.ts'
import type { SourceKind } from './kind.ts'
import { pause } from './poll.ts'

const SOURCE = 'agents'
/** What the last scan saw, for health and for the panel; one record per kind. */
export interface AgentsRecord {
  at: string
  mode: 'auto' | 'manual'
  scanned: number
  open: SessionFinding[]
  /** Every Session the scan saw, for the panel's list; capped so one record cannot grow without bound. */
  findings: SessionFinding[]
}
/** The record lives in KV; a few hundred Sessions are the most one scan writes. */
const MAX_FINDINGS = 300
const RECORD = record<AgentsRecord>('agents:record')
/** A manual scan is kept apart: an hourly scan must not overwrite the sweep a person asked for and is still reading. */
const MANUAL = record<AgentsRecord>('agents:manual')
/** Session state a person archived, by `origin:sessionId` to the revision they put away. */
export const ARCHIVED = record<Record<string, string>>('agents:archived')

/** Whether a finding was archived at exactly this revision; a new message makes a new revision and resurfaces it. */
export const archivedState = (archived: Record<string, string>, finding: SessionFinding): boolean =>
  archived[`${finding.origin}:${finding.sessionId}`] === finding.revision

const AgentsConfigSchema = z.object({
  /** Claude's data directory; its `projects/` holds one transcript per Session. */
  claudeRoot: z.string().default(`${homedir()}/.claude`),
  /** ZCode's task index database. */
  zcodeDb: z.string().default(`${homedir()}/.zcode/v2/tasks-index.sqlite`),
  /** DeepSeek Harness home; its `sessions/` and projection cache are read. */
  dshHome: z.string().default(`${homedir()}/.dsh`),
  /** Sessions older than this many hours are ignored by the timer: the finding is about work that may still be in flight. */
  lookbackHours: z.number().int().min(1).max(24 * 90).default(48),
  /** Range of a manual scan; 0 means every Session the stores still hold, which is what an explicit request asks for. */
  manualLookbackHours: z.number().int().min(0).max(24 * 3650).default(0),
  /**
   * The one store scanned on the timer. Every other store is read only when the request file appears, so historical
   * Claude and ZCode Sessions cost nothing until a person asks for them.
   */
  autoOrigin: z.enum(['dsh', 'claude', 'zcode', 'none']).default('dsh'),
  /** Touching this file makes the next poll scan the stores that are not on the timer, once. */
  manualRequest: z.string().default(`${homedir()}/.dsh/state/superagent/agents-scan.request`),
  /** Directory the scan records are written to: one file per scan, plus `latest.md`. Empty writes no record. */
  reportDir: z.string().default(`${homedir()}/Documents/deepseek-harness/default-workspace/sqb-pm/agents-scans`),
  /**
   * A Session must be quiet this many minutes before an unfinished turn counts. Without it, the Session that is writing
   * right now would report itself as unfinished.
   */
  idleMinutes: z.number().int().min(1).max(1440).default(15),
  pollSeconds: z.number().int().min(60).max(86_400).default(3600),
  failuresBeforeError: z.number().int().min(1).max(20).default(2),
  /** Session ids never reported; `worker-` and `orchestrator-` are always excluded. */
  exclude: z.array(z.string()).default([]),
}).strict()
export type AgentsConfig = z.infer<typeof AgentsConfigSchema>

/** The Trigger for one unfinished Session: one Thread per Session, so its later messages stay together. */
export function sessionTrigger(finding: SessionFinding): Trigger {
  const label = finding.title ?? finding.sessionId
  return {
    id: findingId(finding), source: SOURCE, threads: [{ source: SOURCE, id: `${finding.origin}:${finding.sessionId}` }],
    actor: { source: SOURCE, id: '' }, human: false, at: finding.lastAt,
    text: `[${finding.origin}] 会话「${label}」没有收尾：${finding.reason}${finding.request ? `；最后一句：${finding.request}` : ''}` +
      `${finding.cwd ? `；目录：${finding.cwd}` : ''}${finding.excerpt ? `；最近的对话：${finding.excerpt}` : ''}`,
    meta: { origin: finding.origin, sessionId: finding.sessionId, open: finding.open,
      ...finding.title ? { title: finding.title } : {}, ...finding.cwd ? { cwd: finding.cwd } : {}, revision: finding.revision },
  }
}

export const agentsKind: SourceKind<AgentsConfig> = {
  kind: SOURCE,
  title: { zh: '本机 AI 会话', en: 'Local AI Sessions' },
  description: {
    zh: '只读扫描本机的 Claude、ZCode 与 DSH 会话，把「最后一次请求没有回应」的会话作为事件上报。',
    en: 'Reads the local Claude, ZCode and DSH Session stores and reports a Session whose last request never got an answer.',
  },
  schema: AgentsConfigSchema,
  fields: [
    { key: 'claudeRoot', type: 'text', label: { zh: 'Claude 数据目录', en: 'Claude data directory' },
      hint: { zh: '默认 ~/.claude；只读它的 projects/ 下的转录。', en: 'Defaults to ~/.claude; only its transcripts under projects/ are read.' } },
    { key: 'zcodeDb', type: 'text', label: { zh: 'ZCode 任务索引', en: 'ZCode task index' },
      hint: { zh: '默认 ~/.zcode/v2/tasks-index.sqlite；用 sqlite3 只读查询。', en: 'Defaults to ~/.zcode/v2/tasks-index.sqlite; queried read-only with sqlite3.' } },
    { key: 'dshHome', type: 'text', label: { zh: 'DSH 目录', en: 'DSH home' },
      hint: { zh: '默认 ~/.dsh；读 sessions/ 与投影缓存。', en: 'Defaults to ~/.dsh; reads sessions/ and the projection cache.' } },
    { key: 'autoOrigin', type: 'select', label: { zh: '定时扫描的来源', en: 'Store scanned on the timer' },
      hint: { zh: '默认只定时扫 DSH；其余来源只在请求文件出现时扫一次。选“不自动扫描”则全部手动。', en: 'Only DSH is scanned on the timer by default; the other stores are read once when the request file appears. Choose none to make every store manual.' },
      options: [{ value: 'dsh', label: { zh: 'DSH', en: 'DSH' } }, { value: 'claude', label: { zh: 'Claude', en: 'Claude' } },
        { value: 'zcode', label: { zh: 'ZCode', en: 'ZCode' } }, { value: 'none', label: { zh: '关闭', en: 'Off' } }] },
    { key: 'manualRequest', type: 'text', advanced: true, label: { zh: '手动扫描请求文件', en: 'Manual scan request file' },
      hint: { zh: '给它 touch 一下，下一次轮询会扫一遍非定时的来源，然后删掉这个文件。', en: 'Touching it makes the next poll read the stores that are not on the timer once, then the file is removed.' } },
    { key: 'reportDir', type: 'text', advanced: true, label: { zh: '扫描记录目录', en: 'Scan record directory' },
      hint: { zh: '每次扫描写一个 markdown 记录，并更新 latest.md；留空则不写。', en: 'Every scan writes one markdown record and updates latest.md; empty writes none.' } },
    { key: 'lookbackHours', type: 'number', advanced: true, min: 1, max: 24 * 90, label: { zh: '定时扫描的回看小时数', en: 'Lookback hours on the timer' },
      hint: { zh: '默认 48。只影响定时扫描；更早的会话不会自动上报。', en: 'Default 48. Applies to the timer only; older Sessions are not reported automatically.' } },
    { key: 'manualLookbackHours', type: 'number', advanced: true, min: 0, max: 24 * 3650, label: { zh: '手动扫描的回看小时数', en: 'Lookback hours on a manual scan' },
      hint: { zh: '默认 0 = 不限：点「立即扫描」时扫全部历史会话。', en: 'Default 0 = no limit: Scan now reads every Session the stores still hold.' } },
    { key: 'idleMinutes', type: 'number', advanced: true, min: 1, max: 1440, label: { zh: '静默分钟数', en: 'Idle minutes' },
      hint: { zh: '默认 15。会话必须静默这么久，未收尾才算数——否则正在写字的会话会报告自己。', en: 'Default 15. A Session must be quiet this long before an unfinished turn counts, or the Session writing right now would report itself.' } },
    { key: 'pollSeconds', type: 'number', advanced: true, min: 60, max: 86_400, label: { zh: '扫描间隔 / 秒', en: 'Scan interval / seconds' },
      hint: { zh: '默认 600。只读几个本地文件与一次 sqlite 查询。', en: 'Default 600. A few local file reads and one sqlite query.' } },
    { key: 'exclude', type: 'rows', advanced: true, label: { zh: '排除的会话 ID', en: 'Excluded Session ids' },
      hint: { zh: '这些 ID 不会被上报；worker- 与 orchestrator- 开头的一律跳过。', en: 'These ids are never reported; ids starting with worker- or orchestrator- are always skipped.' },
      columns: [{ key: 'id', type: 'text', label: { zh: '会话 ID', en: 'Session id' }, pattern: '[A-Za-z0-9._-]+' }] },
  ],
  scope: () => ({ listened: true, observed: true, row: 'sessions' }),
  policy: {
    schema: z.object({ allowed: z.array(z.object({ id: z.string().min(1) }).strict()).default([]) }).catchall(z.unknown()),
    fields: [{ key: 'allowed', type: 'rows', label: { zh: '能发起工作的账号', en: 'Accounts that may originate work' },
      hint: { zh: '这个来源没有人类发送者，通常为空；会话是否成为候选由准入表决定。', en: 'No human sender, so this is normally empty; the admission table decides whether a Session becomes a candidate.' },
      columns: [{ key: 'id', type: 'text', label: { zh: '账号', en: 'Account' }, pattern: '[A-Za-z0-9_-]+' }] }],
    explicit: { zh: '没有：这个来源没有人类发送者，只有本机会话的未收尾状态。', en: 'None: this Source has no human sender, only the unfinished state of local Sessions.' },
    rows: () => [{ id: 'sessions', label: { zh: '本机会话', en: 'Local Sessions' }, note: { zh: '由准入表决定', en: 'Decided by the admission table' },
      cells: { listedUnaddressed: false, unlistedAddressed: false, unlistedUnaddressed: true } }],
  },
  health: [SOURCE],
  // The panel's button, and anything else that may ask: touch the request file the poll loop consumes.
  scan: async host => {
    const config = sourceContext(host, agentsKind).config<AgentsConfig>(SOURCE)
    if (!config?.manualRequest) return { requested: false }
    await mkdir(dirname(config.manualRequest), { recursive: true })
    await writeFile(config.manualRequest, new Date().toISOString(), 'utf8')
    return { requested: true }
  },
}

const minutes = (from: string, to: number): number => (to - Date.parse(from)) / 60_000

/** Polls the stores until aborted, reporting only Sessions that are open and quiet. */
async function watch(context: SourceContext, signal: AbortSignal): Promise<void> {
  let failures = 0
  let reported = ''
  const report = (health: Health): void => {
    if (health.detail !== reported) { reported = health.detail; context.report(SOURCE, health) }
  }
  while (!signal.aborted) {
    if (!context.configured()) {
      report({ state: 'starting', detail: 'Waiting for the deployment check' })
      await pause(30_000, signal)
      continue
    }
    const config = context.config<AgentsConfig>(SOURCE)
    if (!config) { report({ state: 'paused', detail: 'Off' }); await pause(60_000, signal); continue }
    try {
      const now = Date.now()
      const scan = (origins: AgentsConfig['autoOrigin'][], lookbackHours: number) => collectSessions({ claudeRoot: config.claudeRoot,
        zcodeDb: config.zcodeDb, dshHome: config.dshHome, now: new Date(now), lookbackHours, exclude: config.exclude,
        origins: origins.flatMap(origin => origin === 'none' ? [] : [origin]) })
      const automatic = config.autoOrigin === 'none' ? [] : await scan([config.autoOrigin], config.lookbackHours)
      // A manual request reads every store over the manual range, replacing the timed set rather than adding to it.
      const manual = existsSync(config.manualRequest)
      if (manual) await rm(config.manualRequest, { force: true })
      const sessions = manual ? await scan(['dsh', 'claude', 'zcode'], config.manualLookbackHours).catch(() => automatic) : automatic
      // A person's archive applies to the state they saw; new activity is a new revision and shows up again.
      const archived = context.state.get(ARCHIVED) ?? {}
      const marked = sessions.map(finding => archivedState(archived, finding) ? { ...finding, archived: true } : finding)
      const open = marked.filter(finding => finding.open && !finding.archived && minutes(finding.lastAt, now) >= config.idleMinutes)
      for (const finding of open) await context.receive(sessionTrigger(finding))
      const record: AgentsRecord = { at: new Date(now).toISOString(), mode: manual ? 'manual' : 'auto', scanned: sessions.length, open,
        findings: marked.slice(0, MAX_FINDINGS) }
      context.atomic(() => { context.state.set(manual ? MANUAL : RECORD, record) })
      // One record per Session, whether or not anything became a ticket: a person reviews the sweep and acts by hand.
      if (config.reportDir) {
        const summary: ScanSummary = { at: record.at, mode: manual ? 'manual' : 'auto',
          lookedBackHours: manual ? config.manualLookbackHours : config.lookbackHours, scanned: sessions.length, open }
        const dir = join(config.reportDir, 'sessions')
        await mkdir(dir, { recursive: true }).catch(() => undefined)
        await Promise.all([
          ...sessions.map(finding => writeFile(join(dir, sessionFileName(finding)), renderSessionRecord(finding), 'utf8').catch(() => undefined)),
          writeFile(join(config.reportDir, 'latest.md'), renderScanIndex(summary, sessions), 'utf8').catch(() => undefined),
        ])
      }
      failures = 0
      const clock = new Date(now).toLocaleTimeString('zh-CN', { hour12: false })
      report({ state: 'ready', detail: `${clock} 扫了 ${String(sessions.length)} 个会话${manual ? '（手动，全部历史）' : ''}${open.length ? `，${String(open.length)} 个未收尾` : '，无未收尾'}` })
    } catch (error) {
      failures += 1
      if (failures >= config.failuresBeforeError) report({ state: 'error', detail: `${String(failures)} consecutive failed scans; last: ${String(error)}` })
    }
    // Wait in short slices: a settings change or a reload takes effect at once instead of after a full hour.
    const until = Date.now() + config.pollSeconds * 1000
    // A manual request also ends the wait, so touching the file scans at once instead of at the next hourly tick.
    while (!signal.aborted && Date.now() < until && !existsSync(config.manualRequest)) await pause(Math.min(5_000, until - Date.now()), signal)
  }
}

export const name = 'dsh-superagent-agents'
export const inject = ['orchestrator']
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.orchestrator.sources.register(agentsKind), 'agents: source kind')
  ctx.effect(() => {
    const source = sourceContext(ctx.orchestrator, agentsKind)
    const controller = new AbortController()
    const running = watch(source, controller.signal).catch((error: unknown) => { source.report(SOURCE, { state: 'error', detail: String(error) }) })
    return async () => { controller.abort(); await running }
  })
}
