/** Type-only management API contract between the web panel and host routes, imported by the panel without bundling host code. */
import type { ModelCatalog } from '@deepseek-ai/dsh-api-session-controller/types'
import type { PromptConfig, Prompts } from './prompts.ts'
import type { PromptsView, StateView, TicketPageView } from './http.ts'
import type { HistoryView } from './settings-history.ts'
import type { OverviewView } from './views/overview.ts'
import type { SettingsView } from './views/settings.ts'
import type { SourceStatusView } from './views/sources.ts'
import type { DecisionListView, SearchView, ThreadDetailView, ThreadListView } from './views/threads.ts'
import type { TicketListView } from './views/tickets.ts'

export const TICKET_FILTERS = ['open', 'person', 'working', 'idle', 'ended'] as const
export const THREAD_FILTERS = ['subscribed', 'evaluating', 'recent', 'all'] as const
export type TicketFilter = typeof TICKET_FILTERS[number]
export type ThreadFilter = typeof THREAD_FILTERS[number]
interface Paged { offset?: number; limit?: number }
/** Whether a context update was already injected into the main Session or is still pending delivery. */
type Delivery = 'injected' | 'pending'

export interface Api {
  'GET state': { response: StateView }
  'GET overview': { response: OverviewView }
  'GET search': { query: { q: string }; response: SearchView }
  'GET sources': { response: SourceStatusView[] }
  'GET settings': { response: SettingsView }
  'POST sources/:id/labels': { response: { added: string[] } }
  'POST sources/:id/scan': { response: { requested: boolean } }
  'POST sessions/archive-finished': { response: { archived: number } }
  'GET agents': { response: { at: string | null; mode: 'auto' | 'manual' | null; scanned: number; findings: AgentsFinding[] } }
  'POST agents/handoff': { body: { origin: string; sessionId: string; assignee?: string }; response: { ticketId: string | null } }
  'POST agents/archive': { body: { origin: string; sessionId: string; revision: string }; response: { archived: true } }
  'POST agents/new': { body: { title: string; scope: string; assignee?: string }; response: { ticketId: string | null } }
  /** The Sessions Tickets run in, with the check item each serves now. */
  'GET sessions': { query?: { assignable?: '1' }; response: { sessions: { id: string; title: string; ticketId: string; ticketTitle: string; stage: string
    live: boolean; lastAt: string; steps: { done: boolean }[]; state: 'running' | 'idle' | 'unloaded'
    /** Whether DSH has this Session on disk, so it appears in the workspace. */
    exists: boolean
    /** Whether a person archived it in the scan list. */
    archived: boolean
    /** Whether it belongs to the workspace the panel is in. */
    inWorkspace: boolean
    /** Every Ticket this Session served, the live ones first. */
    tickets: { id: string; title: string; stage: string; live: boolean; updatedAt: string }[] }[] } }
  'GET threads': { query?: Paged & { filter?: ThreadFilter }; response: ThreadListView }
  'GET threads/:key': { query?: { limit?: number; before?: string; around?: string }; response: ThreadDetailView }
  'POST threads/:key/unsubscribe': { response: { removed: boolean; thread: string; context_delivery: Delivery } }
  'POST triggers/:id/requeue': { response: { queued: boolean } }
  'GET decisions': { query?: Paged & { kind?: string; window?: '24h' }; response: DecisionListView }
  'POST decisions/:id/dismiss': { response: { dismissed: true } }
  'GET tickets': { query?: Paged & { state?: TicketFilter }; response: TicketListView }
  'GET tickets/:id': { response: TicketPageView }
  'POST tickets/:id/retry': { response: { retried: true } }
  'POST tickets/:id/stop': { response: { stopped: true } }
  'POST tickets/:id/complete': { response: { completed: true } }
  'PUT tickets/:id/steps': { body: { steps: { id?: string; text: string; done: boolean }[] }; response: { saved: true } }
  'POST tickets/:id/rerun': { body: { note?: string }; response: { rerun: true } }
  'POST tickets/:id/reopen': { response: { reopened: true } }
  'POST tickets/:id/writable': { body: { writable: boolean }; response: { writable: boolean } }
  'POST tickets/:id/assign': { body: { assignee?: string }; response: { assignee: string } }
  'POST tickets/:id/priority': { body: { priority: number; reason?: string }; response: { priority: number } }
  'POST tickets/:id/comments': { body: { text: string }; response: { added: true } }
  'POST tickets/:id/logs/:logId/decide': { body: { accept: boolean; code?: string }; response: { decided: true } }
  'POST executor/pause': { body: { paused: boolean }; response: { paused: boolean } }
  'PUT settings/:block': { body: { value: unknown; revision: number }; response: { revision: number; restarting: boolean } }
  'GET policy/history': { response: HistoryView }
  'POST policy-sync/:id': { response: { policy: unknown } }
  'POST setup/check': { response: { restarting: true } }
  'GET models': { response: ModelCatalog }
  'GET prompts': { query?: { revision?: number; offset?: number }; response: PromptsView }
  'PUT prompts': { body: { config: PromptConfig; baseRevision: number }; response: { revision: number; context_delivery: Delivery } }
  'POST prompts/preview': { body: PromptConfig; response: ReturnType<Prompts['preview']> }
}
type Path<K> = K extends `${string} ${infer P}` ? P : never
type Params<P> = P extends `${string}:${infer Name}/${infer Rest}` ? Record<Name, string> & Params<Rest>
  : P extends `${string}:${infer Name}` ? Record<Name, string> : unknown
export type RouteParams<K extends keyof Api> = Params<Path<K>>
export type ApiRequest<K extends keyof Api> = RouteParams<K> & Omit<Api[K], 'response'>
export type ApiResponse<K extends keyof Api> = Api[K]['response']

/** One Session from the agents Source's last scan, as the panel lists it. */
export interface AgentsFinding {
  origin: 'claude' | 'zcode' | 'dsh'
  sessionId: string
  title?: string
  cwd?: string
  lastAt: string
  request?: string
  excerpt?: string
  open: boolean
  reason: string
  revision: string
  /** Set when a person archived this exact state; new activity makes a new revision. */
  archived?: boolean
  /** The check item this Session already became, when one exists. */
  ticketId?: string
  /** Whether that check item is still open. */
  ticketOpen?: boolean
}
