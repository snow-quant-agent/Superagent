import { describe, expect, it } from 'vitest'
import { Snapshot } from '../src/sources/project/schema.ts'
import { STALE_AFTER_DAYS, transitionId, transitions } from '../src/sources/project/transition.ts'

const BASE = {
  takenAt: '2026-11-23T00:00:00.000Z',
  repo: '/repo',
  git: { branch: 'develop', upstream: 'origin/develop', ahead: 0, behind: 0,
    dirty: { modified: 0, added: 0, deleted: 0, renamed: 0, untracked: 0, total: 0 }, commits24h: [], commits7d: [], mergePrs: [] },
  quality: { source: 'docs/DEVOPS.md' },
  deploy: { version: '1.0.0', fileAt: '2026-11-20T00:00:00.000Z', ageDays: 3 },
  healthcheck: { generatedAt: '2026-11-22T00:00:00.000Z', ageDays: 1, pages: { total: 39, ok: 39, warn: 0, fail: 0 },
    endpoints: { total: 166, ok: 120, skip: 42, fail: 4 }, failed: [] },
  bugs: { total: 33, fixed: 20, doing: 1, open: [] as { id: string; title: string; status: 'open' }[], partial: 0, unknown: 3 },
  plan: { file: '/plan.yml', milestones: [{ id: 'migration', title: '迁移收尾', status: 'doing' as 'todo' | 'doing' | 'done' | 'dropped' }] },
  engine: { reachable: true, equity: 10_000 },
}

const snapshot = (patch: (value: typeof BASE) => void): Snapshot => {
  const value = structuredClone(BASE)
  patch(value)
  return Snapshot.parse(value)
}

describe('transitions', () => {
  it('reports nothing for the first snapshot, which is only the baseline', () => {
    expect(transitions(undefined, snapshot(() => {}))).toEqual([])
  })

  it('reports nothing when nothing changed', () => {
    expect(transitions(snapshot(() => {}), snapshot(() => {}))).toEqual([])
  })

  it('reports a branch change with both sides', () => {
    const found = transitions(snapshot(() => {}), snapshot(value => { value.git.branch = 'feat/x' }))
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ type: 'branch', object: 'branch', from: 'develop', to: 'feat/x' })
    expect(found[0]?.text).toContain('feat/x')
  })

  it('reports a deploy version change', () => {
    const found = transitions(snapshot(() => {}), snapshot(value => { value.deploy.version = '1.1.0' }))
    expect(found).toEqual([expect.objectContaining({ type: 'deploy', from: '1.0.0', to: '1.1.0' })])
  })

  it('reports a new health-check run by itself, even when the counts are unchanged', () => {
    const found = transitions(snapshot(() => {}), snapshot(value => { value.healthcheck.generatedAt = '2026-11-23T00:00:00.000Z'; value.healthcheck.ageDays = 0 }))
    expect(found).toEqual([expect.objectContaining({ type: 'healthcheck', object: 'run' })])
  })

  it('reports staleness once, when the artefact crosses the threshold', () => {
    const crossing = transitions(snapshot(() => {}), snapshot(value => { value.healthcheck.ageDays = STALE_AFTER_DAYS }))
    expect(crossing).toEqual([expect.objectContaining({ type: 'healthcheck', object: 'stale', to: String(STALE_AFTER_DAYS) })])
    const stillStale = transitions(snapshot(value => { value.healthcheck.ageDays = STALE_AFTER_DAYS }), snapshot(value => { value.healthcheck.ageDays = STALE_AFTER_DAYS + 1 }))
    expect(stillStale.filter(change => change.object === 'stale')).toEqual([])
  })

  it('reports a milestone status change', () => {
    const found = transitions(snapshot(() => {}), snapshot(value => { value.plan.milestones[0]!.status = 'done' }))
    expect(found).toEqual([expect.objectContaining({ type: 'milestone', object: 'migration', from: 'doing', to: 'done' })])
  })

  it('reports the open-bug count when it moves', () => {
    const found = transitions(snapshot(() => {}), snapshot(value => { value.bugs.open = [{ id: 'BUG-003', title: 't', status: 'open' }] }))
    expect(found).toEqual([expect.objectContaining({ type: 'bugs', object: 'open', from: '0', to: '1' })])
  })

  it('orders transitions by type and object, so a batch reads the same every time', () => {
    const found = transitions(snapshot(() => {}), snapshot(value => {
      value.git.branch = 'feat/x'
      value.deploy.version = '1.1.0'
      value.plan.milestones[0]!.status = 'done'
    }))
    expect(found.map(change => change.type)).toEqual(['branch', 'deploy', 'milestone'])
  })
})

describe('transitionId', () => {
  it('embeds the new value, so the same state can never alert twice', () => {
    const [change] = transitions(snapshot(() => {}), snapshot(value => { value.deploy.version = '1.1.0' }))
    expect(change && transitionId(change)).toBe('project:deploy:version:1.1.0')
  })

  it('is stable for the same transition seen twice', () => {
    const first = transitions(snapshot(() => {}), snapshot(value => { value.git.branch = 'feat/x' }))
    const second = transitions(snapshot(() => {}), snapshot(value => { value.git.branch = 'feat/x' }))
    expect(first[0] && transitionId(first[0])).toBe(second[0] && transitionId(second[0] as never))
  })
})
