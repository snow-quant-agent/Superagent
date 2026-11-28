/** Loopback-only management HTTP routes with same-origin enforcement for the web panel. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { THREAD_FILTERS, TICKET_FILTERS, type Api, type ApiResponse, type RouteParams } from './api.ts'
import { sourceSkills } from './context.ts'
import type { ModelCatalog } from '@deepseek-ai/dsh-api-session-controller/types'
import { PromptConflict, SKILL_NAME, SKILL_PREFIX, TEAM_SECTIONS, builtInBase, builtInParts, defaultPrompts, savePrompts, type Prompts }
  from './prompts.ts'
import { policyVersion } from '../policy.ts'
import { SettingsConflict, type Settings } from './settings.ts'
import { SetupError, type SetupProblem } from '../setup.ts'
import { UserError, type EngineForPeople, type Ticket } from '../core/index.ts'
import type { Deployment, Machine } from '../deployment.ts'
import type { DshExecutor } from '../executor/dsh.ts'
import type { Health } from '../sources/host.ts'
import type { SourceRegistry } from '../sources/registry.ts'
import type { Sessions } from './sessions.ts'
import type { Store } from './store.ts'
import { sessionTrigger, type AgentsRecord } from '../sources/agents.ts'
import { findingId } from '../sources/agents/schema.ts'
import { record } from '../kv.ts'
import { sessionIdOf } from '../executor/dsh.ts'
import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { ticketStage } from '../core/stage.ts'

/** The key the agents Source stores its last scan under; the panel reads it here instead of asking the Source. */
const AGENTS_RECORD = record<AgentsRecord>('agents:record')
const AGENTS_MANUAL = record<AgentsRecord>('agents:manual')
const AGENTS_ARCHIVED = record<Record<string, string>>('agents:archived')
/** The scan the panel shows: the last manual sweep while it exists, otherwise the latest timed scan. */
const lastScan = (store: Store): AgentsRecord | undefined => store.get(AGENTS_MANUAL) ?? store.get(AGENTS_RECORD)
import type { TextCache } from './cache.ts'
import type { LinkTarget, ViewHost } from './views/records.ts'
import type { Variable } from './execution-environment.ts'
import { policyHistory } from './settings-history.ts'
import { overview } from './views/overview.ts'
import { settingsView } from './views/settings.ts'
import { sourcesStatus, type SetupState } from './views/sources.ts'
import { decisionList, search, threadDetail, threadList } from './views/threads.ts'
import { executorLoad, ticketDetail, ticketList } from './views/tickets.ts'

export interface HttpHost {
  readonly store: Store
  /** Feishu message links resolved since startup, used by search to match AppLink URLs. */
  readonly sourceLinks: Pick<TextCache, 'entries'>
  readonly sources: SourceRegistry
  readonly prompts: Pick<Prompts, 'current' | 'version' | 'history' | 'preview' | 'save' | 'defaultChanged'>
  readonly sessions: Pick<Sessions, 'status' | 'notify' | 'delivery' | 'state' | 'archive'>
  readonly settings: Pick<Settings, 'view' | 'save' | 'pause' | 'sync' | 'refreshLabels' | 'scanSource'>
  readonly engine: EngineForPeople
  readonly executor: Pick<DshExecutor, 'activeCount'>
  readonly health: Record<string, Health>
  readonly machine: Machine
  readonly masterId: string
  /** Resolves once startup finishes or setup determines what is still missing. */
  readonly ready: Promise<void>
  /** Resolved deployment; throws if read while waiting for setup (`!configured()`). */
  readonly deployment: Deployment
  readonly setupProblem?: SetupProblem | undefined
  readonly feishuProblem?: SetupProblem | undefined
  configured(): boolean
  links(): LinkTarget
  ticketEnvironment(ticket: Ticket): Variable[]
  checkSetup(): void
  requestPass(): void
  models(): Promise<ModelCatalog>
}
/**
 * Represents a client-facing 400 or 404 error raised during management route parsing or lookup.
 * Route handlers throw it when request bodies are malformed or target records are missing, and registerHttp serializes its status and message in the HTTP response.
 */
class RouteError extends Error { constructor(readonly status: 400 | 404, message: string) { super(message) } }
async function readBody(req: IncomingMessage, maxBytes = 128 * 1024): Promise<unknown> {
  let size = 0; const chunks: Buffer[] = []
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk); size += bytes.length
    if (size > maxBytes) throw new RouteError(400, `Request exceeds ${maxBytes} bytes`)
    chunks.push(bytes)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown }
  catch { throw new RouteError(400, 'The request body is not JSON') }
}
function json(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(JSON.stringify(value))
}
export function sameOrigin(req: Pick<IncomingMessage, 'headers'>, port: number): boolean {
  const host = req.headers.host
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return false
  return req.headers['x-orchestrator-request'] === '1' && (req.headers.origin === undefined || req.headers.origin === `http://${host}`)
}
/** Maps errors to HTTP status codes and structured payloads that the panel localizes in the interface language. */
function failure(error: unknown): [number, Record<string, unknown>] {
  if (error instanceof z.ZodError) {
    const issues = error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message }))
    return [400, { error: `Invalid settings: ${issues.map(issue => issue.path).join(', ')}`, issues }]
  }
  if (error instanceof SetupError) return [400, { error: error.message, setup: error.problem }]
  if (error instanceof RouteError) return [error.status, { error: error.message }]
  if (error instanceof UserError) return [error.missing ? 404 : 400, { error: error.message, code: error.code, values: error.values }]
  if (error instanceof SettingsConflict || error instanceof PromptConflict) return [409, { error: error.message }]
  return [500, { error: error instanceof Error ? error.message : String(error) }]
}

function machineView({ stateDir, promptMaxChars, admissionContextMaxPages, admissionContextTimeoutMs }: Machine) {
  return { stateDir, promptMaxChars: promptMaxChars.get(), admissionContextMaxPages: admissionContextMaxPages.get(),
    admissionContextTimeoutMs: admissionContextTimeoutMs.get() }
}
function setupView(runtime: HttpHost) {
  const resolved = runtime.configured() ? runtime.deployment : undefined
  return {
    machine: machineView(runtime.machine), problem: runtime.setupProblem ?? null, feishuProblem: runtime.feishuProblem ?? null,
    accounts: resolved ? { repository: resolved.repository, agent: resolved.github.login, feishu: resolved.feishu ? { appId: resolved.feishu.appId, brand: resolved.feishu.brand, botId: resolved.feishu.botId, name: resolved.feishu.name } : null } : null,
  }
}
/** Build the `/orchestrator/api/state` response consumed by the management panel and `scripts/dsh-superagent status` (`docs/006-deployment.md`). */
export function stateView(runtime: HttpHost) {
  const settings = runtime.store.settings()
  return { setup: setupView(runtime), load: { ...executorLoad(runtime.store, runtime.executor.activeCount()),
    maxWorkers: settings.executor.maxWorkers },
    masterId: runtime.masterId, paused: settings.paused, health: runtime.health }
}
const views = (runtime: HttpHost): ViewHost => ({ store: runtime.store, sources: runtime.sources, links: runtime.links() })
const setupState = (runtime: HttpHost): SetupState => ({ deployment: runtime.configured() ? runtime.deployment : undefined,
  problem: runtime.setupProblem, feishuProblem: runtime.feishuProblem })
export type StateView = ReturnType<typeof stateView>
/** Builds a ticket's detail view; `environment` is empty while waiting for setup because it requires the resolved deployment. */
function ticketPage(runtime: HttpHost, id: string) {
  const detail = ticketDetail(views(runtime), id), ticket = runtime.store.tickets.get(id)
  if (!detail || !ticket) throw new RouteError(404, 'Ticket not found')
  return { ...detail, environment: runtime.configured() ? runtime.ticketEnvironment(ticket) : [] }
}
export type TicketPageView = ReturnType<typeof ticketPage>
function promptsView(runtime: HttpHost, revision: number | undefined, offset: number) {
  const current = runtime.prompts.current()
  const shown = revision === undefined || revision === current.revision ? current : runtime.prompts.version(revision)
  // Each built-in part with the key of its text, which an override records as its base, and for the overrides shown whose
  // built-in text changed since, the text they were edited from when known.
  const parts = Object.entries(builtInParts()).map(([key, part]) => ({ key, ...part, base: builtInBase(part.text) }))
  return { masterId: runtime.masterId, current: shown, defaults: defaultPrompts(), sections: TEAM_SECTIONS, skillName: SKILL_NAME.source,
    builtin: Object.keys(sourceSkills), skillPrefix: SKILL_PREFIX, parts, defaultChanged: runtime.prompts.defaultChanged(shown.config),
    ...runtime.sessions.status(), ...runtime.prompts.history(offset) }
}
export type PromptsView = ReturnType<typeof promptsView>

interface Input<K extends keyof Api> {
  params: RouteParams<K>; query: Record<string, string>; body: (maxBytes?: number) => Promise<unknown>
}
type Routes = { [K in keyof Api]: (input: Input<K>) => ApiResponse<K> | Promise<ApiResponse<K>> }
const offset = z.coerce.number().int().nonnegative().catch(0)
const limit = (fallback: number, max: number) => z.coerce.number().int().positive().catch(fallback).transform(value => Math.min(max, value))
const TicketsQuery = z.object({ state: z.enum(TICKET_FILTERS).catch('open'), offset, limit: limit(20, 1000) })
const ThreadsQuery = z.object({ filter: z.enum(THREAD_FILTERS).catch('subscribed'), offset, limit: limit(20, 1000) })
const ThreadQuery = z.object({ limit: limit(50, 100), before: z.string().optional(), around: z.string().optional() })
const DecisionsQuery = z.object({ kind: z.string().default(''), window: z.literal('24h').optional().catch(undefined), offset,
  limit: limit(30, 200) })
const count = z.coerce.number().int().nonnegative()
const PromptsQuery = z.object({ revision: count.optional(), offset: count.default(0) })
const SourceBlock = z.templateLiteral(['source:', z.string().regex(/^[a-z][a-z0-9-]*$/)])
const SettingsBlockSchema = z.union([z.enum(['policy', 'eval', 'executor']), SourceBlock])
const SaveRequest = z.object({ value: z.unknown(), revision: z.number().int().nonnegative() })

function routes(runtime: HttpHost): Routes {
  const { store } = runtime
  const ticket = (id: string) => { if (!store.tickets.get(id)) throw new RouteError(404, 'Ticket not found'); return id }
  const promptBody = (input: { body: (maxBytes?: number) => Promise<unknown> }) => input.body(4 * runtime.machine.promptMaxChars.get() + 4096)
  return {
    'GET state': () => stateView(runtime),
    'GET overview': () => overview(views(runtime), runtime.health, policyVersion(store.settings()),
      executorLoad(store, runtime.executor.activeCount()), runtime.setupProblem ?? runtime.feishuProblem),
    'GET search': ({ query }) => search(views(runtime), query.q ?? '', runtime.sourceLinks),
    'GET sources': () => sourcesStatus(views(runtime), runtime.health, setupState(runtime)),
    'GET settings': () => settingsView(store, runtime.sources, runtime.health, setupState(runtime), runtime.machine.stateDir),
    'POST sources/:id/labels': ({ params }) => runtime.settings.refreshLabels(params.id),
    'POST sources/:id/scan': ({ params }) => runtime.settings.scanSource(params.id),
    // Archive every per-Ticket worker Session whose Ticket has ended: the cleanup for a workspace already piling up.
    'POST sessions/archive-finished': async () => {
      const onDisk = new Set<string>()
      const dshHome = ((store.settings().sources.agents?.config ?? {}) as { dshHome?: string }).dshHome ?? join(homedir(), '.dsh')
      const roots = await readdir(join(dshHome, 'sessions'), { withFileTypes: true }).catch(() => [])
      for (const workspace of roots) {
        if (!workspace.isDirectory()) continue
        for (const entry of await readdir(join(dshHome, 'sessions', workspace.name), { withFileTypes: true }).catch(() => []))
          if (entry.isDirectory()) onDisk.add(entry.name)
      }
      let archived = 0
      for (const id of onDisk) {
        if (!id.startsWith('worker-')) continue
        if (store.tickets.get(id.slice('worker-'.length))?.ended === undefined) continue
        await runtime.sessions.archive(id)
        archived += 1
      }
      return { archived }
    },
    'GET agents': () => {
      const stored = lastScan(store)
      const ticketOf = (origin: string, sessionId: string) => store.tickets.list().find(ticket => {
        const meta = store.triggers.get(ticket.origin.triggerId)?.meta as { origin?: string; sessionId?: string } | undefined
        return meta?.origin === origin && meta?.sessionId === sessionId
      })
      return { at: stored?.at ?? null, mode: stored?.mode ?? null, scanned: stored?.scanned ?? 0,
        findings: (stored?.findings ?? []).map(finding => {
          const ticket = ticketOf(finding.origin, finding.sessionId)
          // Archiving and the ticket's state are read now, not as the scan saw them: a person expects the row to move
          // the moment they act, not on the next scan.
          const archived = (store.get(AGENTS_ARCHIVED) ?? {})[`${finding.origin}:${finding.sessionId}`] === finding.revision
          return { ...finding, ...archived ? { archived: true } : {},
            ...ticket ? { ticketId: ticket.id, ticketOpen: !ticket.ended } : {} }
        }) }
    },
    // A person opens a matter by hand: a fresh Trigger on its own Thread, accepted at once. It exists because a Trigger can
    // start only one Ticket, so continuing finished work needs a new matter rather than a second ticket on the old Trigger.
    'GET sessions': async ({ query }) => {
      type Item = { id: string; title: string; stage: string; live: boolean; updatedAt: string }
      type Row = { id: string; title: string; ticketId: string; ticketTitle: string; stage: string; live: boolean; lastAt: string
        steps: { done: boolean }[]; tickets: Item[] }
      const desk = store.settings().executor.desk
      const rows = new Map<string, Row>()
      for (const ticket of store.tickets.list()) {
        const id = ticket.assignee || desk || `worker-${ticket.id}`
        const live = ticket.ended === undefined
        const stage = ticketStage(ticket)
        const item: Item = { id: ticket.id, title: ticket.title,
          stage: stage.stage === 'person' ? stage.action ?? 'answer' : stage.stage, live, updatedAt: ticket.updatedAt }
        const previous = rows.get(id)
        // The Session's current check item wins; every Ticket it served stays listed under it.
        if (!previous) rows.set(id, { id, title: ticket.title, ticketId: ticket.id, ticketTitle: ticket.title, stage: item.stage,
          live, lastAt: ticket.updatedAt, steps: ticket.steps ?? [], tickets: [item] })
        else {
          previous.tickets.push(item)
          if ((live && !previous.live) || (live === previous.live && ticket.updatedAt > previous.lastAt)) {
            Object.assign(previous, { title: ticket.title, ticketId: ticket.id, ticketTitle: ticket.title, stage: item.stage,
              live, lastAt: ticket.updatedAt, steps: ticket.steps ?? [] })
          }
        }
      }
      for (const row of rows.values()) row.tickets.sort((left, right) => Number(right.live) - Number(left.live)
        || right.updatedAt.localeCompare(left.updatedAt))
      // Sessions a person opened in DSH are assignable too, though no Ticket has run in them yet.
      for (const finding of lastScan(store)?.findings ?? []) {
        if (finding.origin !== 'dsh' || rows.has(finding.sessionId)) continue
        rows.set(finding.sessionId, { id: finding.sessionId, title: finding.title ?? '', ticketId: '', ticketTitle: '',
          stage: '', live: false, lastAt: finding.lastAt, steps: [], tickets: [] })
      }
      // Sessions that really exist in DSH, read from its store: a scan skips the worker Sessions it must not report.
      const onDisk = new Set<string>()
      const dshHome = ((store.settings().sources.agents?.config ?? {}) as { dshHome?: string }).dshHome ?? join(homedir(), '.dsh')
      const roots = await readdir(join(dshHome, 'sessions'), { withFileTypes: true }).catch(() => [])
      for (const workspace of roots) {
        if (!workspace.isDirectory()) continue
        const entries = await readdir(join(dshHome, 'sessions', workspace.name), { withFileTypes: true }).catch(() => [])
        for (const entry of entries) if (entry.isDirectory()) onDisk.add(entry.name)
      }
      // DSH groups Sessions by workspace, and one Ticket's work directory is a workspace of its own: offer the one the main
      // Session belongs to, so the list matches what the person sees in their sidebar.
      const wsFile = await readFile(join(dshHome, 'storages/workspace.json'), 'utf8').catch(() => '{}')
      const ws = JSON.parse(wsFile) as { global?: { defaultWorkspaceId?: string; archivedSessionIds?: string[] }
        tables?: { workspaces?: Record<string, { sessionIds?: string[] }> } }
      // The sidebar groups by workspace and lists them all, so every workspace's Sessions are offered.
      const inWorkspace = new Set(Object.values(ws.tables?.workspaces ?? {}).flatMap(space => space.sessionIds ?? []))
      // A Session a person archived is put away: it is still on disk, but it is not offered as a place to work.
      // Only the sidebar's archive: what a person hid in their workspace is what the picker should hide too.
      const archivedIds = new Set(ws.global?.archivedSessionIds ?? [])
      const all = [...rows.values()].map(row => ({ ...row, state: runtime.sessions.state(row.id),
        exists: onDisk.has(row.id), archived: archivedIds.has(row.id), inWorkspace: inWorkspace.has(row.id) }))
      // `assignable=1`: what a person can pick as a place to work — in their workspaces, on disk, not archived.
      const sessions = query?.assignable === '1'
        ? all.filter(row => row.inWorkspace && row.exists && !row.archived)
        : all
      return { sessions }
    },
    'POST agents/new': async ({ body }) => {
      const { title, scope, assignee } = z.object({ title: z.string().trim().min(1).max(160), scope: z.string().trim().min(1).max(1500),
        // Any Session id: the picker offers the ones a person sees in their workspace.
        assignee: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/).optional() }).parse(await body())
      const at = new Date().toISOString()
      const id = `manual:${at}:${Math.random().toString(36).slice(2, 8)}`
      runtime.engine.receive({ id, source: 'agents', threads: [{ source: 'agents', id: `manual:${id}` }],
        actor: { source: 'agents', id: '' }, human: false, at, text: scope, meta: { origin: 'manual', title } })
      const decision = runtime.engine.decide(id, { kind: 'accept', title, scope, reason: '手工新建的事项',
        rules: ['session-handoff'], name: `manual-item`, ...assignee ? { assignee } : {} })
      return { ticketId: decision.ticketId ?? null }
    },
    // A person hands a Session over from the panel: the same Trigger the scan emitted is accepted directly, so the result
    // does not depend on the assessor judging it worthwhile a second time.
    // A person puts one Session's current state away: it stops being open, and new activity brings it back.
    'POST agents/archive': async ({ body }) => {
      const { origin, sessionId, revision } = z.object({ origin: z.string(), sessionId: z.string(), revision: z.string() }).parse(await body())
      store.atomic(() => {
        const archived = { ...(store.get(AGENTS_ARCHIVED) ?? {}) }
        archived[`${origin}:${sessionId}`] = revision
        store.set(AGENTS_ARCHIVED, archived)
      })
      return { archived: true }
    },
    'POST agents/handoff': async ({ body }) => {
      const { origin, sessionId, assignee } = z.object({ origin: z.string(), sessionId: z.string(),
        assignee: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/).optional() }).parse(await body())
      const stored = lastScan(store)
      const finding = stored?.findings.find(item => item.origin === origin && item.sessionId === sessionId)
      if (!finding) throw new RouteError(404, 'This Session is not in the last scan; scan again first')
      const triggerId = findingId(finding)
      // A finished Session has no Trigger yet; ingesting the one the scan would emit lets a person pick it up anyway.
      if (!store.triggers.get(triggerId)) runtime.engine.receive(sessionTrigger(finding))
      const title = `只读交接：${finding.origin} 会话「${(finding.title ?? finding.sessionId).slice(0, 80)}」`
      // An inferred candidate is accepted only on the rules its assessment matched; a person's click names the rule the
      // scan exists for, and the decision records that the handoff came from the panel.
      const decision = runtime.engine.decide(triggerId, { kind: 'accept', title,
        scope: `只读调查并给出计划：${(finding.request ?? finding.reason).slice(0, 600)}`, reason: '手工从面板交接',
        rules: ['session-handoff'], name: `handoff-${finding.origin}`, ...assignee ? { assignee } : {} })
      // Acting on a Session ends its archive: the person is no longer asking to be left alone about it.
      store.atomic(() => {
        const archived = { ...(store.get(AGENTS_ARCHIVED) ?? {}) }
        if (`${origin}:${sessionId}` in archived) { delete archived[`${origin}:${sessionId}`]; store.set(AGENTS_ARCHIVED, archived) }
      })
      return { ticketId: decision.ticketId ?? null }
    },
    'GET threads': ({ query }) => {
      const { filter, offset, limit } = ThreadsQuery.parse(query)
      return threadList(views(runtime), filter, offset, limit)
    },
    'GET threads/:key': ({ params, query }) => {
      const { limit, before, around } = ThreadQuery.parse(query)
      const detail = threadDetail(views(runtime), params.key, before, limit, around)
      if (!detail) throw new RouteError(404, 'Thread not found')
      return detail
    },
    'POST threads/:key/unsubscribe': async ({ params }) => {
      const removed = runtime.engine.unsubscribe(params.key)
      return { removed, thread: params.key, context_delivery: await runtime.sessions.delivery(`subscription:${params.key}`) }
    },
    'POST triggers/:id/requeue': ({ params }) => {
      const queued = runtime.engine.reevaluate(params.id)
      runtime.requestPass()
      return { queued }
    },
    'GET decisions': ({ query }) => {
      const { kind, window, offset, limit } = DecisionsQuery.parse(query)
      const since = window ? new Date(Date.now() - 86_400_000).toISOString() : ''
      return decisionList(views(runtime), kind.split(',').filter(Boolean), offset, limit, since)
    },
    'POST decisions/:id/dismiss': ({ params }) => { runtime.engine.dismiss(params.id); return { dismissed: true } },
    'GET tickets': ({ query }) => {
      const { state, offset, limit } = TicketsQuery.parse(query)
      return ticketList(views(runtime), state, offset, limit)
    },
    'GET tickets/:id': ({ params }) => ticketPage(runtime, params.id),
    'POST tickets/:id/retry': ({ params }) => { const id = ticket(params.id); runtime.engine.retryTicket(id); return { retried: true } },
    'POST tickets/:id/stop': ({ params }) => { const id = ticket(params.id); runtime.engine.stopTicket(id); return { stopped: true } },
    'POST tickets/:id/complete': ({ params }) => { const id = ticket(params.id); runtime.engine.completeTicket(id); return { completed: true } },
    'PUT tickets/:id/steps': async ({ params, body }) => {
      const id = ticket(params.id)
      const { steps } = z.object({ steps: z.array(z.object({ id: z.string().optional(), text: z.string().max(200), done: z.boolean() })).max(50) })
        .parse(await body())
      runtime.engine.setSteps(id, steps)
      return { saved: true }
    },
    'POST tickets/:id/rerun': async ({ params, body }) => {
      const id = ticket(params.id)
      const { note } = z.object({ note: z.string().max(1000).optional() }).parse(await body().catch(() => ({})))
      runtime.engine.rerunTicket(id, note)
      return { rerun: true }
    },
    'POST tickets/:id/reopen': ({ params }) => { const id = ticket(params.id); runtime.engine.reopenTicket(id); return { reopened: true } },
    'POST tickets/:id/logs/:logId/decide': async ({ params, body }) => {
      const id = ticket(params.id)
      const { accept, code } = z.object({ accept: z.boolean(), code: z.string().max(40).optional() }).parse(await body())
      runtime.engine.decideLog(id, params.logId, accept, code)
      return { decided: true }
    },
    'POST tickets/:id/comments': async ({ params, body }) => {
      const id = ticket(params.id)
      const { text } = z.object({ text: z.string().trim().min(1).max(4000) }).parse(await body())
      runtime.engine.comment(id, text, 'person')
      return { added: true }
    },
    'POST tickets/:id/priority': async ({ params, body }) => {
      const id = ticket(params.id)
      const { priority, reason } = z.object({ priority: z.number().int().min(-1).max(3), reason: z.string().max(300).optional() })
        .parse(await body())
      runtime.engine.setPriority(id, priority, reason)
      return { priority }
    },
    'POST tickets/:id/assign': async ({ params, body }) => {
      const id = ticket(params.id)
      const { assignee } = z.object({ assignee: z.string().max(80).optional() }).parse(await body())
      runtime.engine.setAssignee(id, assignee)
      return { assignee: assignee ?? '' }
    },
    'POST tickets/:id/writable': async ({ params, body }) => {
      const id = ticket(params.id)
      const { writable } = z.object({ writable: z.boolean() }).parse(await body())
      runtime.engine.setWritable(id, writable)
      return { writable }
    },
    'POST executor/pause': async ({ body }) => runtime.settings.pause(z.object({ paused: z.boolean() }).parse(await body()).paused, 'panel'),
    'PUT settings/:block': async ({ params, body }) => {
      const block = SettingsBlockSchema.parse(params.block)
      const known = !block.startsWith('source:') || runtime.sources.instances().some(instance => `source:${instance.id}` === block)
      if (!known) throw new RouteError(404, 'Source not found')
      const request = SaveRequest.parse(await body())
      return runtime.settings.save(block, request.value, request.revision, 'panel')
    },
    'GET policy/history': () => policyHistory(store, runtime.sources, policyVersion(store.settings())),
    'POST policy-sync/:id': async ({ params }) => ({ policy: await runtime.settings.sync(params.id) }),
    'POST setup/check': () => { runtime.checkSetup(); return { restarting: true } },
    'GET models': () => runtime.models(),
    'GET prompts': ({ query }) => { const { revision, offset } = PromptsQuery.parse(query); return promptsView(runtime, revision, offset) },
    'PUT prompts': async input => {
      const request = z.object({ config: z.unknown(), baseRevision: z.number().int().nonnegative() }).parse(await promptBody(input))
      return savePrompts(runtime, request.config, request.baseRevision, 'panel')
    },
    'POST prompts/preview': async input => runtime.prompts.preview(await promptBody(input)),
  }
}
function decoded(segment: string): string {
  try { return decodeURIComponent(segment) } catch { throw new RouteError(400, 'A path segment has a malformed escape') }
}
function match(table: Routes, method: string, segments: string[]) {
  for (const [route, run] of Object.entries(table)) {
    const [verb, path] = route.split(' ') as [string, string]
    const pattern = path.split('/')
    const fits = pattern.length === segments.length && pattern.every((part, index) => part.startsWith(':') || part === segments[index])
    if (verb !== method || !fits) continue
    const params: Record<string, string> = {}
    pattern.forEach((part, index) => { if (part.startsWith(':')) params[part.slice(1)] = decoded(segments[index]!) })
    return { run: run as (input: Input<keyof Api>) => unknown, params }
  }
  return undefined
}
export function registerHttp(ctx: Context, runtime: HttpHost): () => void {
  if (ctx.webServer.host !== '127.0.0.1') throw new Error('Orchestrator management requires a loopback Web server')
  const table = routes(runtime)
  const disposers = [
    ctx.webServer.register({ kind: 'prefix', path: '/orchestrator', handler: async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      if (!url.pathname.startsWith('/orchestrator/api/')) { res.writeHead(404); res.end(); return }
      if (!sameOrigin(req, ctx.webServer.port)) { json(res, 403, { error: 'Same-origin management request required' }); return }
      try {
        await runtime.ready
        const route = match(table, req.method ?? 'GET', url.pathname.slice('/orchestrator/api/'.length).split('/'))
        if (!route) throw new RouteError(404, 'Unknown operation')
        const query = Object.fromEntries(url.searchParams)
        json(res, 200, await route.run({ params: route.params as never, query, body: maxBytes => readBody(req, maxBytes) }))
      } catch (error) { json(res, ...failure(error)) }
    } })]
  return () => { for (const dispose of disposers) dispose() }
}
