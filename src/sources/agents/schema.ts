/**
 * Findings about the machine's other AI Sessions: where they run, what they were asked, and whether that request is
 * still open. Pure types and parsers; every reader takes its text, so each store is testable without the store.
 */
import { z } from 'zod'

export const ORIGINS = ['claude', 'zcode', 'dsh'] as const
export type Origin = typeof ORIGINS[number]

/** One Session found on disk, normalized across the three stores. */
export const SessionFinding = z.object({
  origin: z.enum(ORIGINS),
  /** The store's own Session id, stable across polls. */
  sessionId: z.string(),
  title: z.string().optional(),
  /** Working directory the Session belongs to, when the store records one. */
  cwd: z.string().optional(),
  /** Last activity, ISO. */
  lastAt: z.string(),
  /** The newest request a person made in that Session, as that Session recorded it. */
  request: z.string().optional(),
  /** The Session's own reply just before that request; the new worker needs it to know what was already done. */
  lastReply: z.string().optional(),
  /** The last few turns as one short transcript excerpt, so a handoff starts with context instead of a single line. */
  excerpt: z.string().optional(),
  /** Whether that request has no answer yet. */
  open: z.boolean(),
  /** Why the finding is open, in words a person reads in the report. */
  reason: z.string(),
  /** Stable identity of the state this finding describes; a new value means new activity. */
  revision: z.string(),
  /** Set when a person put this state away: it stays listed but is no longer open, and new activity resurfaces it. */
  archived: z.boolean().optional(),
})
export type SessionFinding = z.infer<typeof SessionFinding>

/** A finding's Trigger id: the same state never alerts twice, and new activity makes a new id. */
export const findingId = (finding: SessionFinding): string =>
  `session:${finding.origin}:${finding.sessionId}:${finding.revision}`

const short = (text: string, max = 400): string => text.replace(/\s+/g, ' ').trim().slice(0, max)

/** Text of a Claude message, whose content is a string or a list of typed blocks. */
export function claudeText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.flatMap(block => {
    if (!block || typeof block !== 'object') return []
    const item = block as { type?: string; text?: string }
    return item.type === 'text' && typeof item.text === 'string' ? [item.text] : []
  }).join('\n')
}

/**
 * Reads the last meaningful record of a Claude transcript: the newest `user` or `assistant` entry, skipping the
 * bookkeeping records the tool writes (modes, snapshots, sidechains and local-command caveats).
 */
export interface ClaudeRecord { kind: 'user' | 'assistant'; text: string; uuid?: string; at?: string }

/** The newest `count` meaningful messages, newest first, so a handoff can carry the reply that preceded the request. */
export function claudeRecent(transcriptTail: string, count = 2): ClaudeRecord[] {
  const found: ClaudeRecord[] = []
  const lines = transcriptTail.split('\n').filter(line => line.trim())
  for (let index = lines.length - 1; index >= 0 && found.length < count; index -= 1) {
    let value: Record<string, unknown>
    try {
      value = JSON.parse(lines[index]!) as Record<string, unknown>
    } catch {
      // A tail may start mid-line; the incomplete first line is not evidence.
      continue
    }
    if (value.isSidechain === true) continue
    const type = value.type
    if (type !== 'user' && type !== 'assistant') continue
    const message = (value.message ?? {}) as { content?: unknown }
    const text = claudeText(message.content)
    if (type === 'user' && /<local-command-caveat>|\[Request interrupted by user\]/.test(text)) continue
    if (!text) continue
    found.push({ kind: type, text: short(text), ...typeof value.uuid === 'string' ? { uuid: value.uuid } : {},
      ...typeof value.timestamp === 'string' ? { at: value.timestamp } : {} })
  }
  return found
}

/** The newest meaningful message of a Claude transcript. */
export function claudeTail(transcriptTail: string): ClaudeRecord | undefined {
  return claudeRecent(transcriptTail, 1)[0]
}

/** A row of ZCode's `tasks` table, as its own index holds it. */
export const ZcodeTask = z.object({
  task_id: z.string(),
  title: z.string().default(''),
  task_status: z.string().nullable().default(null),
  cli_last_outcome: z.string().nullable().default(null),
  handoff_pending: z.number().nullable().default(null),
  workspace_path: z.string().default(''),
  /** ZCode's own searchable digest of the conversation: the request and the assistant's replies. */
  searchable_text: z.string().default(''),
  root_path: z.string().default(''),
  created_at: z.number().default(0),
  updated_at: z.number(),
  archived: z.number().default(0),
})
export type ZcodeTask = z.infer<typeof ZcodeTask>

/** Whether a ZCode task is still open: not completed, or explicitly waiting for a handoff. */
export function zcodeOpen(task: ZcodeTask): { open: boolean; reason: string } {
  if (task.handoff_pending === 1) return { open: true, reason: 'ZCode 任务在等待交接（handoff_pending）' }
  const status = (task.task_status ?? '').toLowerCase()
  if (status === 'completed') return { open: false, reason: 'ZCode 任务已完成' }
  if (!status) return { open: true, reason: 'ZCode 任务没有状态记录' }
  return { open: true, reason: `ZCode 任务状态为 ${status}` }
}

/** The DSH session rows that decide whether its last turn is still open. */
export const DshTurnBoundary = z.object({
  openTurnStartSeq: z.number().nullable().optional(),
  lastStepBoundary: z.object({ kind: z.string() }).optional(),
}).partial().passthrough()

export interface DshTurn { prompt?: string; response?: string }
export const DshTurnOutline = z.object({ turns: z.array(z.object({ prompt: z.string().optional(), response: z.string().optional() }).partial()).optional() })
  .partial().passthrough()

/**
 * Whether a DSH Session is waiting on something. Two signals, strongest first: a step that never ended (the host stopped
 * mid-turn), and a last turn that has a prompt but no response (a question was asked and never answered). A Session whose
 * last turn has both is idle, which is not unfinished.
 */
export function dshOpen(outline: z.infer<typeof DshTurnOutline> | undefined, openStep?: unknown): { open: boolean; reason: string } {
  if (openStep !== null && openStep !== undefined) return { open: true, reason: 'DSH 会话的一个轮次开始了但没有收尾' }
  const turns = outline?.turns ?? []
  const last = turns.at(-1)
  if (!last) return { open: false, reason: 'DSH 会话没有轮次记录' }
  if (last.prompt && !last.response) return { open: true, reason: 'DSH 会话最后一轮提了问但没有回答' }
  return { open: false, reason: 'DSH 会话最后一轮已答完' }
}

/**
 * A ZCode task's digest as a short handoff excerpt: the request first, then where the conversation stopped. The middle is
 * dropped rather than the ends, because a handoff needs both what was asked and how far it got.
 */
export function zcodeExcerpt(text: string, head = 300, tail = 600): string | undefined {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return undefined
  return clean.length <= head + tail ? clean : `${clean.slice(0, head)} … ${clean.slice(-tail)}`
}

/**
 * Whether a ZCode task is worth reporting at all. Two kinds are not Sessions: the placeholder rows a failed task
 * creation leaves (no title, no timestamps), and tasks the operator archived, which are put away on purpose.
 */
export function zcodeReportable(task: { title: string; created_at: number; updated_at: number; archived: number }): boolean {
  if (task.archived === 1) return false
  return !(task.title.trim() === '' && task.created_at <= 0 && task.updated_at <= 0)
}
