/**
 * SQB project Source: polls the checkout read-only, keeps the newest snapshot, and reports only its own health.
 * The Source produces no Triggers yet (M3 opens tickets from threshold rules); it exists so the panel can show the
 * project state and so later stages read one measured record instead of re-deriving it.
 */
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import type { OutboundMessage, Trigger } from '../core/index.ts'
import { record } from '../kv.ts'
import { collect } from './project/collect.ts'
import { alerts, dayKey, digestDue, digestMessage, enqueue } from './project/outbox.ts'
import { decisions, renderDigest, renderFull, type Decision } from './project/render.ts'
import type { Snapshot } from './project/schema.ts'
import { transitionId, transitions } from './project/transition.ts'
import { sourceContext, type Health, type SourceContext } from './host.ts'
import type { SourceKind } from './kind.ts'
import { pause } from './poll.ts'

const SOURCE = 'project'
/** One measured record per kind: the snapshot, the digest rendered from it, and the questions it raises. */
export interface ProjectRecord { at: string; snapshot: Snapshot; digest: string; decisions: Decision[] }
/**
 * Where the Channel writes. `SourceChannel.send` is handed the message and the command runner only, never the instance
 * configuration, so the poll loop publishes the configured directory here for the Channel to read.
 */
let bridge = ''
const RECORD = record<ProjectRecord>('project:record')
/** Calendar day of the last digest written, so a restart does not send a second one. */
const LAST_DIGEST = record<string>('project:last-digest')

const ProjectConfigSchema = z.object({
  /**
   * Absolute path of the SQB checkout. Read in place: this Source never clones it and never writes to it. Empty means
   * "not configured yet": the kind exists as soon as it is enabled, and a required field would make the whole settings
   * page unreadable before anyone could fill it in.
   */
  repo: z.string().default(''),
  /** Absolute path of plan.yml, the milestone list a person edits. */
  planFile: z.string().optional(),
  /** Engine base URL for the background equity line. */
  engineUrl: z.string().optional(),
  /** Directory the QQ bridge reads. Empty writes no messages at all, which is the default until a bridge exists. */
  outboxDir: z.string().default(''),
  /** Local hour after which the daily digest is written. */
  digestHour: z.number().int().min(0).max(23).default(8),
  pollSeconds: z.number().int().min(60).max(86_400).default(900),
  /** Consecutive failed polls before the health entry turns red; one network blip stays quiet. */
  failuresBeforeError: z.number().int().min(1).max(20).default(2),
}).strict()
export type ProjectConfig = z.infer<typeof ProjectConfigSchema>

export const projectKind: SourceKind<ProjectConfig> = {
  kind: SOURCE,
  title: { zh: 'SQB 项目进度', en: 'SQB project' },
  description: {
    zh: '只读采集 SQB 仓库的 git、质量门、部署版本、体检产物与已知缺陷，存成一份快照，供日报与工单使用。',
    en: 'Reads the SQB repository\'s git state, quality gates, deployed version, health-check artefacts and known bugs into one snapshot for the digest and tickets.',
  },
  schema: ProjectConfigSchema,
  fields: [
    { key: 'repo', type: 'text', label: { zh: '仓库路径', en: 'Checkout path' },
      hint: { zh: '绝对路径。原地只读：不 clone、不写、不跑测试。', en: 'Absolute path. Read in place: never cloned, never written, tests never run.' } },
    { key: 'planFile', type: 'text', advanced: true, label: { zh: '里程碑清单', en: 'Milestone list' },
      hint: { zh: 'plan.yml 的绝对路径；人编辑，本来源只读。文件里的格式只支持 milestones: 与 4 空格缩进的字段。', en: 'Absolute path of plan.yml, edited by a person and only read here. Only `milestones:` and its 4-space-indented fields are parsed.' } },
    { key: 'engineUrl', type: 'text', advanced: true, label: { zh: '引擎地址', en: 'Engine URL' },
      hint: { zh: '可选，例如 http://127.0.0.1:5001。只读一次 /api/state 取权益，取不到不影响快照。', en: 'Optional, such as http://127.0.0.1:5001. One read of /api/state for the equity line; failing it does not fail the snapshot.' } },
    { key: 'outboxDir', type: 'text', advanced: true, label: { zh: 'QQ outbox 目录', en: 'QQ outbox directory' },
      hint: { zh: '绝对路径，例如 ~/.dsh/state/superagent/qq-outbox。留空则不产生任何消息。这里只写文件，发送由外面的 bridge 负责。', en: 'Absolute path, such as ~/.dsh/state/superagent/qq-outbox. Empty writes no messages. This only writes files; a bridge outside sends them.' } },
    { key: 'digestHour', type: 'number', advanced: true, min: 0, max: 23, label: { zh: '日报时间 / 小时', en: 'Digest hour' },
      hint: { zh: '按本机时区，默认 8。当天过了这个小时且还没写过，就写一份日报（每天最多一份）。', en: 'Local time, default 8. Once the hour has passed and no digest was written today, one is written (at most one a day).' } },
    { key: 'pollSeconds', type: 'number', advanced: true, min: 60, max: 86_400, label: { zh: '采集间隔 / 秒', en: 'Collection interval / seconds' },
      hint: { zh: '默认 900。采集只跑几条只读 git 命令和文件读取，代价很低。', en: 'Default 900. A poll runs a few read-only git commands and file reads, so it is cheap.' } },
    { key: 'failuresBeforeError', type: 'number', advanced: true, min: 1, max: 20, label: { zh: '连续失败几次后报异常', en: 'Failed polls before reporting an error' },
      hint: { zh: '单次失败会在下一次采集时自动重试。', en: 'A single failure is retried on the next collection.' } },
  ],
  // Replies (a report, an answer, a question) go to the same QQ outbox the digest uses; the poll loop publishes its path.
  channel: {
    send: async (_host, message: OutboundMessage): Promise<'sent' | 'gone'> => {
      if (!bridge) return 'gone'
      await enqueue(bridge, { id: `reply:${message.id}`, kind: 'alert', text: message.text, at: new Date().toISOString() })
      return 'sent'
    },
    link: address => ({ url: '', label: { zh: `QQ 回复（${address.kind ?? ''}）`, en: `QQ reply (${address.kind ?? ''})` } }),
  },
  // Every Trigger here is senderless, so the gate can only ever admit it as an inferred candidate (see policy.ts machineGate).
  scope: () => ({ listened: true, observed: true, row: 'events' }),
  policy: {
    schema: z.object({ allowed: z.array(z.object({ id: z.string().min(1) }).strict()).default([]) }).catchall(z.unknown()),
    fields: [{ key: 'allowed', type: 'rows', label: { zh: '能发起工作的账号', en: 'Accounts that may originate work' },
      hint: { zh: '这个来源没有人类发送者，所以这个名单通常为空；跃变是否成为候选由准入表决定。', en: 'This Source has no human sender, so this list is normally empty; the admission table decides whether a transition becomes a candidate.' },
      columns: [{ key: 'id', type: 'text', label: { zh: '账号', en: 'Account' }, pattern: '[A-Za-z0-9_-]+' }] }],
    explicit: { zh: '没有：这个来源没有人类发送者，只有采集器产生的跃变。', en: 'None: this Source has no human sender, only transitions the collector produces.' },
    rows: () => [{ id: 'events', label: { zh: '项目跃变', en: 'Project transitions' }, note: { zh: '由准入表决定', en: 'Decided by the admission table' },
      cells: { listedUnaddressed: false, unlistedAddressed: false, unlistedUnaddressed: true } }],
  },
  health: [SOURCE],
}

/** Polls until aborted, replacing the stored record on success and reporting failures once they stop looking transient. */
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
    const config = context.config<ProjectConfig>(SOURCE)
    if (!config) {
      report({ state: 'paused', detail: 'Off' })
      await pause(60_000, signal)
      continue
    }
    bridge = config.outboxDir
    if (!config.repo) {
      report({ state: 'paused', detail: 'Waiting for the checkout path in the Source settings' })
      await pause(60_000, signal)
      continue
    }
    try {
      const now = new Date()
      const snapshot = await collect({ repo: config.repo, planFile: config.planFile, engineUrl: config.engineUrl, now })
      const previous = context.state.get(RECORD)
      const changes = transitions(previous?.snapshot, snapshot)
      // Emit before storing: a Trigger that fails to enter is retried on the next poll, while the alternative — storing
      // first — would lose the transition, because the next diff would already be empty.
      for (const change of changes) {
        const trigger: Trigger = {
          id: transitionId(change), source: SOURCE, threads: [{ source: SOURCE, id: change.type }],
          actor: { source: SOURCE, id: '' }, human: false, at: change.at, text: change.text,
          channel: { source: SOURCE, thread: change.type, address: { kind: 'qq' } },
          meta: { type: change.type, object: change.object, ...change.from === undefined ? {} : { from: change.from }, ...change.to === undefined ? {} : { to: change.to } },
        }
        await context.receive(trigger)
      }
      const record: ProjectRecord = { at: snapshot.takenAt, snapshot, digest: renderDigest(snapshot), decisions: decisions(snapshot) }
      context.atomic(() => { context.state.set(RECORD, record) })
      if (config.outboxDir) {
        if (digestDue(now, context.state.get(LAST_DIGEST), config.digestHour)) {
          const message = digestMessage(snapshot, record.digest)
          if (await enqueue(config.outboxDir, message, renderFull(snapshot)))
            context.atomic(() => { context.state.set(LAST_DIGEST, dayKey(now)) })
        }
        for (const message of alerts(changes, now.toISOString())) await enqueue(config.outboxDir, message)
      }
      failures = 0
      report({ state: 'ready', detail: `${snapshot.git.branch} · 未提交 ${String(snapshot.git.dirty.total)} · ${String(record.decisions.length)} 个待决` })
    } catch (error) {
      failures += 1
      if (failures >= config.failuresBeforeError)
        report({ state: 'error', detail: `${String(failures)} consecutive failed polls; last: ${String(error)}` })
    }
    await waitForNextPoll(config.pollSeconds * 1000, signal, config, () => context.config<ProjectConfig>(SOURCE))
  }
}

/**
 * Waits for the next poll in short slices, so a settings change (a new interval, a new checkout) takes effect within
 * seconds instead of after the current sleep. Without this a 15-minute interval would also delay every correction by
 * 15 minutes, which is how this Source itself was first misconfigured.
 */
async function waitForNextPoll(milliseconds: number, signal: AbortSignal, config: ProjectConfig,
  current: () => ProjectConfig | undefined): Promise<void> {
  const until = Date.now() + milliseconds
  const captured = JSON.stringify(config)
  while (!signal.aborted && Date.now() < until) {
    if (JSON.stringify(current()) !== captured) return
    await pause(Math.min(5_000, until - Date.now()), signal)
  }
}

export const name = 'dsh-superagent-project'
export const inject = ['orchestrator']
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.orchestrator.sources.register(projectKind), 'project: source kind')
  ctx.effect(() => {
    const source = sourceContext(ctx.orchestrator, projectKind)
    const controller = new AbortController()
    // An unhandled rejection terminates the DSH process, so a failure escaping the loop becomes source health instead.
    const running = watch(source, controller.signal)
      .catch((error: unknown) => { source.report(SOURCE, { state: 'error', detail: String(error) }) })
    return async () => { controller.abort(); await running }
  })
}
