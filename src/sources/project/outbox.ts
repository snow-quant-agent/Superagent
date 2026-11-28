/**
 * The delivery side of the project Source: messages for the QQ bridge, written as files. A file is the only channel that
 * survives a stopped relay and can be retried, and it carries the full report a short message cannot.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Snapshot } from './schema.ts'
import type { Transition } from './transition.ts'

export interface OutboxMessage {
  id: string
  kind: 'digest' | 'alert'
  text: string
  /** Absolute path of the full report the message refers to. */
  file?: string
  at: string
}

/** A file name that keeps the message id readable and safe on every filesystem. */
export const fileSafe = (id: string): string => id.replace(/[^A-Za-z0-9._-]+/g, '-')

/** Calendar day of a moment in the service's local time, used to run one digest per day. */
export const dayKey = (at: Date): string =>
  `${String(at.getFullYear())}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`

/** Whether today's digest is due: past the configured hour and not yet written for this day. */
export function digestDue(at: Date, lastDay: string | undefined, hour: number): boolean {
  return at.getHours() >= hour && lastDay !== dayKey(at)
}

/** Transitions a person should hear about the same day: delivery and verification, not every edit. */
export function alertable(change: Transition): boolean {
  if (change.type === 'deploy') return true
  if (change.type === 'healthcheck') return change.object === 'stale' || readFailures(change.text) > 0
  return false
}

const readFailures = (text: string): number => {
  const match = /(\d+) 个页面失败、(\d+) 个接口失败/.exec(text)
  return match ? Number(match[1]) + Number(match[2]) : 0
}

/**
 * Writes one message, plus its report when given. Returns false when the message is already queued: a relay that has not
 * run yet must not be given the same digest twice.
 */
export async function enqueue(dir: string, message: OutboxMessage, report?: string): Promise<boolean> {
  await mkdir(dir, { recursive: true })
  const name = fileSafe(message.id)
  const target = join(dir, `${name}.json`)
  const body: OutboxMessage = { ...message }
  if (report !== undefined) {
    body.file = join(dir, `${name}.md`)
    await writeFile(body.file, report, 'utf8')
  }
  // `wx` fails when the file exists, which is the duplicate case: the caller then leaves its bookkeeping untouched.
  try {
    await writeFile(target, `${JSON.stringify(body, null, 1)}\n`, { encoding: 'utf8', flag: 'wx' })
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
}

/** The alert messages a batch of transitions produces, one per alertable change. */
export function alerts(changes: readonly Transition[], at: string): OutboxMessage[] {
  return changes.filter(alertable).map(change => ({ id: `alert:${change.type}:${change.object}:${change.to ?? 'gone'}`, kind: 'alert' as const, text: change.text, at }))
}

/** The digest message for a snapshot. */
export function digestMessage(snapshot: Snapshot, digest: string): OutboxMessage {
  return { id: `digest:${dayKey(new Date(snapshot.takenAt))}`, kind: 'digest', text: digest, at: snapshot.takenAt }
}
