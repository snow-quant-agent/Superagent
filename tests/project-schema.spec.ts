import { describe, expect, it } from 'vitest'
import { bugStatus, parseDevops, parseGitStatus, parseKnownBugs, parsePlan } from '../src/sources/project/schema.ts'

const BUGS = `# 已知 Bug

## BUG-001 · 表格写状态

| 字段 | 内容 |
|------|------|
| **状态** | ✅ 已修复 (2026-06-04) |
| **严重级** | P0 |

## BUG-022: 冒号当分隔符（标题里写状态 ✅ 已修复）

| 字段 | 内容 |
|------|------|
| **严重级** | P1 |

## BUG-050 · 既无表格状态也无标题状态（P1，2026-11-03）

| 字段 | 内容 |
|------|------|
| **严重级** | P1 |

## BUG-051 · 修复中

| **状态** | 🔧 修复中 (2026-06-06) |

## 不是缺陷的小节

正文。
`

describe('parseKnownBugs', () => {
  it('accepts both · and : as the heading separator', () => {
    const ids = parseKnownBugs(BUGS).map(bug => bug.id)
    expect(ids).toEqual(['BUG-001', 'BUG-022', 'BUG-050', 'BUG-051'])
  })

  it('prefers the table row and falls back to the heading text', () => {
    const [table, heading, neither] = parseKnownBugs(BUGS)
    expect(table?.status).toBe('fixed')
    expect(heading?.status).toBe('fixed')
    expect(neither?.status).toBe('unknown')
  })

  it('reads severity from the table', () => {
    expect(parseKnownBugs(BUGS)[0]?.severity).toBe('P0')
  })

  it('ignores a section that is not a defect', () => {
    expect(parseKnownBugs(BUGS).some(bug => bug.id === '不是缺陷的小节')).toBe(false)
  })
})

describe('bugStatus', () => {
  it('checks 部分 before 修复, since 部分修复 contains 修复', () => {
    expect(bugStatus('🟡 部分修复')).toBe('partial')
    expect(bugStatus('✅ 已修复')).toBe('fixed')
    expect(bugStatus('🔧 修复中')).toBe('doing')
    expect(bugStatus('❌ 待修复（低危，死代码）')).toBe('open')
    expect(bugStatus('P1，2026-11-03')).toBe('unknown')
  })
})

const DEVOPS = `## Current reality (measured, not assumed)

| Gate | Result |
|---|---|
| \`ruff check .\` (whole repo) | 0 errors |
| \`lint-imports\` | 3 contracts kept, 0 broken |
| \`db_schema_auditor\` | exit 0 |
| \`pytest tests/unit\` | 1 463 passed |
| \`pytest\` (whole repo) | **9 failures** of 2 235 — pre-existing |
`

describe('parseDevops', () => {
  const quality = parseDevops(DEVOPS)

  it('reads thousands-grouped counts', () => {
    expect(quality.unitPassed).toBe(1463)
    expect(quality.wholeTotal).toBe(2235)
    expect(quality.wholeFailures).toBe(9)
  })

  it('keeps the gate text and names its source', () => {
    expect(quality.ruff).toBe('0 errors')
    expect(quality.contracts).toBe('3 contracts kept, 0 broken')
    expect(quality.source).toBe('docs/DEVOPS.md')
  })

  it('leaves an absent gate undefined instead of zero', () => {
    const bare = parseDevops('no table here')
    expect(bare.unitPassed).toBeUndefined()
    expect(bare.wholeFailures).toBeUndefined()
  })
})

describe('parseGitStatus', () => {
  it('counts by porcelain code', () => {
    const dirty = parseGitStatus([' M a.ts', 'MM b.ts', 'D  c.ts', 'R  d.ts -> e.ts', 'A  f.ts', '?? g/', ''].join('\n'))
    expect(dirty).toEqual({ modified: 2, added: 1, deleted: 1, renamed: 1, untracked: 1, total: 6 })
  })

  it('ignores blank lines', () => {
    expect(parseGitStatus('\n\n').total).toBe(0)
  })
})

const PLAN = `# 注释行
milestones:
  - id: a
    title: 第一件事
    status: doing
    note: 备注里可以有中文
  - id: b
    title: "第二件事"
    status: todo
  - id: c
    title: 默认状态
`

describe('parsePlan', () => {
  it('parses the yaml subset', () => {
    const milestones = parsePlan(PLAN)
    expect(milestones.map(milestone => milestone.id)).toEqual(['a', 'b', 'c'])
    expect(milestones[0]).toMatchObject({ title: '第一件事', status: 'doing', note: '备注里可以有中文' })
    expect(milestones[1]?.title).toBe('第二件事')
  })

  it('defaults a missing status to todo', () => {
    expect(parsePlan(PLAN)[2]?.status).toBe('todo')
  })

  it('accepts JSON instead', () => {
    expect(parsePlan(JSON.stringify({ milestones: [{ id: 'x', title: 'X', status: 'done' }] }), true)[0]?.status).toBe('done')
  })

  it('throws on a field outside a milestone rather than guessing', () => {
    expect(() => parsePlan('milestones:\n  - id: a\n    title: A\nowner: someone\n')).toThrow(/unexpected line.*owner: someone/)
    expect(() => parsePlan('milestones:\n    title: A\n')).toThrow(/outside a milestone/)
  })
})
