import { describe, expect, it } from 'vitest'
import { handoffSession } from '../src/executor/dsh.ts'
import type { Trigger } from '../src/core/index.ts'

const trigger = (meta: Record<string, unknown>): Trigger => ({
  id: 'session:dsh:s1:r1', source: 'agents', threads: [{ source: 'agents', id: 'dsh:s1' }],
  actor: { source: 'agents', id: '' }, human: false, at: '2026-11-24T01:00:00.000Z', text: 'x', meta,
})

describe('handoffSession', () => {
  it('continues a DSH Session in place', () => {
    expect(handoffSession(trigger({ origin: 'dsh', sessionId: 'session-abc' }))).toBe('session-abc')
  })

  it('sends Claude and ZCode findings to a new worker instead', () => {
    expect(handoffSession(trigger({ origin: 'claude', sessionId: 'demo' }))).toBeUndefined()
    expect(handoffSession(trigger({ origin: 'zcode', sessionId: 'task-1' }))).toBeUndefined()
  })

  it('needs an id and a trigger', () => {
    expect(handoffSession(trigger({ origin: 'dsh' }))).toBeUndefined()
    expect(handoffSession(trigger({ origin: 'dsh', sessionId: '' }))).toBeUndefined()
    expect(handoffSession(undefined)).toBeUndefined()
  })

  it('ignores a trigger from another Source that happens to carry the same meta', () => {
    expect(handoffSession({ ...trigger({ origin: 'dsh', sessionId: 's' }), source: 'project' })).toBeUndefined()
  })
})
