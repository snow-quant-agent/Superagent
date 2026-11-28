/**
 * Turns two snapshots into the transitions worth a Trigger. Pure, so the rule set is testable without a repository or a
 * running service. A transition's id embeds the new value, which makes re-observing the same state a duplicate instead of
 * a second alert.
 */
import type { Snapshot } from './schema.ts'

export interface Transition {
  /** Stable rule name; also the Thread name, so one kind of event keeps one conversation. */
  type: string
  /** What changed, in the snapshot's own vocabulary (a milestone id, a version, a branch). */
  object: string
  from?: string
  to?: string
  at: string
  /** The sentence a person reads; it states the measurement, never an interpretation. */
  text: string
}

/** A health-check artefact older than this is reported once as stale, not as a pass. */
export const STALE_AFTER_DAYS = 7

export function transitions(previous: Snapshot | undefined, next: Snapshot): Transition[] {
  // The first snapshot is the baseline: reporting every field of it would be a startup flood, not news.
  if (!previous) return []
  const at = next.takenAt
  const found: Transition[] = []
  const change = (type: string, object: string, from: string | undefined, to: string | undefined, text: string): void => {
    if (from === to) return
    found.push({ type, object, ...from === undefined ? {} : { from }, ...to === undefined ? {} : { to }, at, text })
  }

  change('branch', 'branch', previous.git.branch, next.git.branch, `分支从 \`${previous.git.branch}\` 变成 \`${next.git.branch}\``)
  change('deploy', 'version', previous.deploy.version, next.deploy.version,
    `部署版本从 \`${previous.deploy.version ?? '未知'}\` 变成 \`${next.deploy.version ?? '未知'}\``)

  // A new health-check run is news by itself: the previous stale warning no longer applies, whether or not it passed.
  if (previous.healthcheck.generatedAt !== next.healthcheck.generatedAt && next.healthcheck.generatedAt) {
    const failed = next.healthcheck.pages?.fail ?? 0
    const endpoints = next.healthcheck.endpoints?.fail ?? 0
    found.push({ type: 'healthcheck', object: 'run', from: previous.healthcheck.generatedAt ?? '无', to: next.healthcheck.generatedAt, at,
      text: `体检跑了一次：${String(failed)} 个页面失败、${String(endpoints)} 个接口失败` })
  }
  const before = previous.healthcheck.ageDays
  const after = next.healthcheck.ageDays
  if (after !== undefined && after >= STALE_AFTER_DAYS && (before === undefined || before < STALE_AFTER_DAYS)) {
    found.push({ type: 'healthcheck', object: 'stale', ...before === undefined ? {} : { from: String(before) }, to: String(after), at,
      text: `体检产物已经 ${String(after)} 天没有更新，不能当作通过` })
  }

  const status = (snapshot: Snapshot, id: string): string | undefined => snapshot.plan.milestones.find(milestone => milestone.id === id)?.status
  for (const milestone of next.plan.milestones)
    change('milestone', milestone.id, status(previous, milestone.id), milestone.status,
      `里程碑 \`${milestone.id}\`（${milestone.title}）从 \`${status(previous, milestone.id) ?? '无'}\` 变成 \`${milestone.status}\``)

  change('bugs', 'open', String(previous.bugs.open.length), String(next.bugs.open.length),
    `待修复缺陷数量从 ${String(previous.bugs.open.length)} 变成 ${String(next.bugs.open.length)}`)

  return found.sort((left, right) => `${left.type}:${left.object}`.localeCompare(`${right.type}:${right.object}`))
}

/** The Trigger id of a transition: the new value is part of the id, so the same state never alerts twice. */
export const transitionId = (transition: Transition): string =>
  `project:${transition.type}:${transition.object}:${transition.to ?? 'gone'}`
