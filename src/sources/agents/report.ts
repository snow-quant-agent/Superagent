/**
 * Records of one scan, one file per Session: what the Session was about, how far it got, and everything needed to pick it
 * up by hand. Written for every Session the scan saw, not only the open ones, so a person can review the whole sweep.
 */
import type { SessionFinding } from './schema.ts'

export interface ScanSummary {
  /** ISO time of the scan. */
  at: string
  mode: 'auto' | 'manual'
  lookedBackHours: number
  scanned: number
  /** Every Session the scan found open, whether or not it became a ticket. */
  open: SessionFinding[]
}

const clock = (iso: string): string => {
  const at = Date.parse(iso)
  // A store that never recorded a time reports the epoch; that is missing data, not January 1970.
  if (!Number.isFinite(at) || at < Date.UTC(2000, 0, 1)) return '未知'
  return new Date(at).toLocaleString('zh-CN', { hour12: false })
}
const RANGE = (hours: number): string => hours <= 0 ? '全部历史' : `${String(hours)} 小时`
/** A file name that is stable per Session and safe on every filesystem. */
export const sessionFileName = (finding: SessionFinding): string =>
  `${finding.origin}-${finding.sessionId.replace(/[^A-Za-z0-9._-]+/g, '-')}.md`

/** One Session's record: its identity, its state, its last exchange, and the two ways a person can act on it. */
export function renderSessionRecord(finding: SessionFinding): string {
  const name = finding.title ?? finding.sessionId
  const lines = [
    `# [${finding.origin}] ${name}`,
    '',
    `- 状态：${finding.open ? `**未收尾** — ${finding.reason}` : `已收尾 — ${finding.reason}`}`,
    `- 会话 ID：\`${finding.origin}:${finding.sessionId}\``,
    `- 最后活动：${clock(finding.lastAt)}`,
    ...(finding.cwd ? [`- 目录：\`${finding.cwd}\``] : []),
    '',
    '## 最后一句',
    '',
    finding.request ? finding.request : '（这个来源没有留下消息内容）',
    '',
  ]
  if (finding.excerpt && finding.excerpt !== finding.request) {
    lines.push('## 最近的对话', '', finding.excerpt, '')
  }
  lines.push('## 怎么处理', '',
    `- 接手：告诉 agent「接手 \`${finding.origin}:${finding.sessionId}\`」，它会按只读交接开一张工单（DSH 会话则把消息投回原会话）。`,
    '- 忽略：不用做什么；下次扫描会覆盖这份记录。',
    '')
  return lines.join('\n')
}

/** The index of one scan: counts first, then the Sessions, open ones above the rest, each linking to its own record. */
export function renderScanIndex(summary: ScanSummary, findings: readonly SessionFinding[]): string {
  const mode = summary.mode === 'manual' ? '手动' : '定时'
  const open = findings.filter(finding => finding.open)
  const rest = findings.filter(finding => !finding.open)
  const lines = [
    `# 本机 AI 会话扫描 · ${clock(summary.at)}`,
    '',
    `- 模式：${mode}（回看 ${RANGE(summary.lookedBackHours)}）`,
    `- 共 ${String(summary.scanned)} 个会话，${String(open.length)} 个未收尾`,
    `- 每个会话一份记录，在 \`sessions/\` 下；本文件每次扫描覆盖`,
    '',
  ]
  const row = (finding: SessionFinding): string => {
    const name = (finding.title ?? finding.sessionId).replace(/\s+/g, ' ').replaceAll('|', '\\|').slice(0, 80)
    return `| ${finding.origin} | ${name} | ${clock(finding.lastAt)} | ${finding.open ? '未收尾' : '已收尾'} | [记录](sessions/${sessionFileName(finding)}) |`
  }
  const table = (items: SessionFinding[]): string[] => ['| 来源 | 会话 | 最后活动 | 状态 | 记录 |', '| --- | --- | --- | --- | --- |', ...items.map(row)]
  if (open.length) lines.push('## 未收尾', '', ...table(open), '')
  else lines.push('没有未收尾的会话。', '')
  if (rest.length) lines.push('## 已收尾', '', ...table(rest), '')
  return lines.join('\n')
}
