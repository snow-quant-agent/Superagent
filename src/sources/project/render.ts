/**
 * Renders a snapshot twice: a short digest sized for a QQ message, and a full markdown report for reading later.
 * The digest never hides an unknown as a pass and never states a fact the snapshot does not hold.
 */
import type { Snapshot } from './schema.ts'

/** A question the report puts to the operator, with the answers a one-word reply can choose from. */
export interface Decision { key: string; text: string; options: string[] }

const day = (iso: string | undefined): string => iso ? iso.slice(5, 10) : '未知'
const local = (iso: string | undefined): string => {
  if (!iso) return '未知'
  const at = Date.parse(iso)
  if (!Number.isFinite(at)) return iso
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(at)
}
const short = (text: string, max = 26): string => text.length > max ? `${text.slice(0, max - 1)}…` : text

/** Thresholds are the written rules the philosophy asks for: work nobody asked for needs a rule, not a mood. */
export const RULES = { stalledDays: 3, deployStaleDays: 14, healthcheckStaleDays: 7, dirtyMigrationDeletes: 20 } as const

/** Questions the snapshot itself raises, ordered by how much they block: delivery, then verification, then hygiene. */
export function decisions(snapshot: Snapshot, now = new Date()): Decision[] {
  const found: Decision[] = []
  const health = snapshot.healthcheck.ageDays
  if (health === undefined || health >= RULES.healthcheckStaleDays)
    found.push({ key: 'healthcheck', text: health === undefined ? '体检产物读不到，要不要现在跑一次体检？' : `体检产物停在 ${local(snapshot.healthcheck.generatedAt)}，${String(health)} 天未刷新，要不要跑一次？`, options: ['跑一次', '先不跑', '以后别问'] })
  if (snapshot.deploy.ageDays !== undefined && snapshot.deploy.ageDays >= RULES.deployStaleDays)
    found.push({ key: 'deploy', text: `部署停在 ${snapshot.deploy.version ?? '未知版本'}（${String(snapshot.deploy.ageDays)} 天），要不要重新部署？`, options: ['重新部署', '先不动', '说明原因'] })
  if (snapshot.git.dirty.deleted >= RULES.dirtyMigrationDeletes)
    found.push({ key: 'migration', text: `未提交里有 ${String(snapshot.git.dirty.deleted)} 个删除，迁移是否收尾？`, options: ['收尾提交', '还在改', '先搁置'] })
  const stalled = snapshot.git.lastCommitAt ? Math.floor((now.getTime() - Date.parse(snapshot.git.lastCommitAt)) / 86_400_000) : undefined
  if (stalled !== undefined && stalled >= RULES.stalledDays)
    found.push({ key: 'stalled', text: `已经 ${String(stalled)} 天没有提交，是在做别的还是卡住了？`, options: ['在做别的', '卡住了', '暂停项目'] })
  return found.slice(0, 3)
}

/** The digest: five measured lines, one background line, and the questions that need a one-word answer. */
export function renderDigest(snapshot: Snapshot, now = new Date()): string {
  const git = snapshot.git
  const quality = snapshot.quality
  const dirty = git.dirty
  const lines: string[] = [`【SQB 开发日报 · ${local(snapshot.takenAt).slice(0, 5)}】`]

  lines.push(`代码 ${git.branch}${git.ahead || git.behind ? `（领先 ${String(git.ahead)} / 落后 ${String(git.behind)}）` : ''}；未提交 ${String(dirty.total)}（改 ${String(dirty.modified)} / 删 ${String(dirty.deleted)} / 新 ${String(dirty.untracked)}）`)
  const recent = git.commits7d.slice(0, 3).map(commit => short(commit.subject))
  lines.push(`     近 7 天 ${String(git.commits7d.length)} 条提交${recent.length ? `：${recent.join('、')}` : ''}`)
  lines.push(`质量 单测基线 ${quality.unitPassed !== undefined ? `${String(quality.unitPassed)} passed` : '未知'}；全量 ${quality.wholeFailures !== undefined ? `${String(quality.wholeFailures)} 条 known failures` : '未知'}（${quality.source}）`)
  lines.push(`     lint ${quality.ruff ? `${quality.ruff}（${quality.source} 基线，未实测）` : '未知（无产物）'}`)
  const deploy = snapshot.deploy
  lines.push(`交付 部署 ${deploy.version ?? '未知版本'}${deploy.ageDays !== undefined ? `（${String(deploy.ageDays)} 天前）` : ''}`)
  const health = snapshot.healthcheck
  if (health.ageDays === undefined) lines.push('体检 产物读不到，状态未知 ⚠')
  else if (health.ageDays === 0) lines.push(`体检 今天跑过：${String(health.pages?.fail ?? 0)} 页失败 / ${String(health.endpoints?.fail ?? 0)} 接口失败`)
  else lines.push(`体检 最新产物 ${local(health.generatedAt)}，${String(health.ageDays)} 天未刷新 ⚠ 不等于通过`)

  const milestones = snapshot.plan.milestones
  if (milestones.length) {
    const doing = milestones.filter(milestone => milestone.status === 'doing')
    lines.push(`待办 ${String(milestones.length)} 项里程碑：${doing.length ? `进行中 ${doing.map(milestone => milestone.title).join('、')}` : '全部未开工'}`)
  }
  lines.push(`背景 ${snapshot.engine.reachable && snapshot.engine.equity !== undefined ? `权益 ${snapshot.engine.equity.toFixed(2)}（引擎 ${local(snapshot.engine.updatedAt)}）` : '引擎不可达'}`)

  const questions = decisions(snapshot, now)
  if (questions.length) {
    lines.push('⚠ 待你决策')
    questions.forEach((decision, index) => {
      lines.push(`  ${String(index + 1)}. ${decision.text}`)
      lines.push(`     可回：${decision.options.join(' / ')}`)
    })
  } else {
    lines.push('✅ 没有需要你处理的事')
  }
  return lines.join('\n')
}

/** The full report: the digest plus the detail behind each line, for reading when a number surprises someone. */
export function renderFull(snapshot: Snapshot, now = new Date()): string {
  const out: string[] = [`# SQB 开发进度 · ${local(snapshot.takenAt)}`, '', '```text', renderDigest(snapshot, now), '```', '']
  out.push('## Git', '', `- 分支：\`${snapshot.git.branch}\`（upstream \`${snapshot.git.upstream || '无'}\`，领先 ${String(snapshot.git.ahead)} / 落后 ${String(snapshot.git.behind)}）`, `- 未提交：${String(snapshot.git.dirty.total)} 项（修改 ${String(snapshot.git.dirty.modified)} / 删除 ${String(snapshot.git.dirty.deleted)} / 新增 ${String(snapshot.git.dirty.untracked)} / 重命名 ${String(snapshot.git.dirty.renamed)}）`, `- 最近提交：${snapshot.git.lastCommitAt ?? '未知'}`)
  if (snapshot.git.commits7d.length) {
    out.push('', '| 提交 | 日期 | 标题 |', '| --- | --- | --- |', ...snapshot.git.commits7d.slice(0, 15).map(commit => `| \`${commit.sha}\` | ${day(commit.at)} | ${commit.subject} |`))
  }
  if (snapshot.git.mergePrs.length) out.push('', `合并记录：${snapshot.git.mergePrs.slice(0, 3).map(commit => `${day(commit.at)} ${commit.subject}`).join('；')}`)

  out.push('', '## 质量门', '', `- 单测：${snapshot.quality.unitPassed !== undefined ? `${String(snapshot.quality.unitPassed)} passed` : '未知'}`, `- 全量：${snapshot.quality.wholeFailures !== undefined ? `${String(snapshot.quality.wholeFailures)} failures / ${String(snapshot.quality.wholeTotal ?? 0)}` : '未知'}`, `- ruff：${snapshot.quality.ruff ?? '未知'}`, `- 契约：${snapshot.quality.contracts ?? '未知'}`, `- 来源：${snapshot.quality.source}（文档基线，本次未实测）`)

  out.push('', '## 交付与体检', '', `- 部署版本：${snapshot.deploy.version ?? '未知'}${snapshot.deploy.fileAt ? `（状态文件 ${local(snapshot.deploy.fileAt)}）` : ''}`, `- 体检产物：${snapshot.healthcheck.generatedAt ?? '读不到'}${snapshot.healthcheck.ageDays !== undefined ? `（${String(snapshot.healthcheck.ageDays)} 天前）` : ''}`)
  if (snapshot.healthcheck.pages) out.push(`- 页面：${String(snapshot.healthcheck.pages.ok)} ok / ${String(snapshot.healthcheck.pages.warn)} warn / ${String(snapshot.healthcheck.pages.fail)} fail（共 ${String(snapshot.healthcheck.pages.total)}）`)
  if (snapshot.healthcheck.endpoints) out.push(`- 接口：${String(snapshot.healthcheck.endpoints.ok)} ok / ${String(snapshot.healthcheck.endpoints.skip)} skip / ${String(snapshot.healthcheck.endpoints.fail)} fail（共 ${String(snapshot.healthcheck.endpoints.total)}）`)
  if (snapshot.healthcheck.failed.length) out.push(`- 失败接口：${snapshot.healthcheck.failed.join('、')}`)

  out.push('', '## 已知缺陷', '', `共 ${String(snapshot.bugs.total)} 条：已修复 ${String(snapshot.bugs.fixed)} / 待修复 ${String(snapshot.bugs.open.length)} / 修复中 ${String(snapshot.bugs.doing)} / 部分 ${String(snapshot.bugs.partial)} / 未标注 ${String(snapshot.bugs.unknown)}`)
  if (snapshot.bugs.open.length) {
    out.push('', '| ID | 严重级 | 标题 |', '| --- | --- | --- |', ...snapshot.bugs.open.map(bug => `| ${bug.id} | ${bug.severity ?? '-'} | ${bug.title} |`))
  }

  if (snapshot.plan.milestones.length) {
    out.push('', `## 里程碑（${snapshot.plan.file ?? 'plan.yml'}）`, '', '| ID | 状态 | 标题 | 备注 |', '| --- | --- | --- | --- |', ...snapshot.plan.milestones.map(milestone => `| ${milestone.id} | ${milestone.status} | ${milestone.title} | ${milestone.note ?? ''} |`))
  }

  const questions = decisions(snapshot, now)
  out.push('', '## 待你决策', '')
  out.push(...questions.length ? questions.map((decision, index) => `${String(index + 1)}. ${decision.text} —— 可回：${decision.options.join(' / ')}`) : ['没有需要处理的事。'])
  out.push('', `> 采集于 ${snapshot.takenAt}，仓库 \`${snapshot.repo}\`。只读采集，未修改任何文件。`)
  return out.join('\n')
}
