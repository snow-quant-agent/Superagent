import { describe, expect, it } from 'vitest'
import { claudeRecent, claudeTail, dshOpen, findingId, zcodeExcerpt, zcodeOpen, zcodeReportable, type SessionFinding } from '../src/sources/agents/schema.ts'
import { scanDsh } from '../src/sources/agents/collect.ts'
import { sessionTrigger } from '../src/sources/agents.ts'
import { renderScanIndex, renderSessionRecord, sessionFileName } from '../src/sources/agents/report.ts'

const line = (value: unknown): string => JSON.stringify(value)
const transcript = (...lines: string[]): string => `${lines.join('\n')}\n`

const mode = line({ type: 'mode', mode: 'normal', sessionId: 's1' })
const snapshot = line({ type: 'file-history-snapshot', snapshot: { trackedFileBackups: {} } })

describe('claudeTail', () => {
  it('reads a person’s unanswered message as open', () => {
    const tail = transcript(mode, snapshot,
      line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] }, timestamp: '2026-11-23T10:00:00Z' }),
      line({ type: 'user', message: { role: 'user', content: '帮我跑一下测试' }, uuid: 'u2', timestamp: '2026-11-23T10:01:00Z' }))
    expect(claudeTail(tail)).toMatchObject({ kind: 'user', text: '帮我跑一下测试', at: '2026-11-23T10:01:00Z' })
  })

  it('reads a Claude reply as closed', () => {
    const tail = transcript(line({ type: 'user', message: { role: 'user', content: '你好' } }),
      line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '你好，有什么可以帮你的' }] } }))
    expect(claudeTail(tail)?.kind).toBe('assistant')
  })

  it('skips bookkeeping records, sidechains and command caveats', () => {
    const tail = transcript(
      line({ type: 'user', message: { role: 'user', content: '真正的请求' } }),
      line({ type: 'file-history-snapshot', snapshot: {} }),
      line({ type: 'user', isSidechain: true, message: { role: 'user', content: '子代理的消息' } }),
      line({ type: 'user', message: { role: 'user', content: '<local-command-caveat>命令输出</local-command-caveat>' } }))
    expect(claudeTail(tail)).toMatchObject({ kind: 'user', text: '真正的请求' })
  })

  it('returns nothing when the tail holds no message', () => {
    expect(claudeTail(transcript(mode, snapshot))).toBeUndefined()
    expect(claudeTail('')).toBeUndefined()
  })

  it('tolerates a tail that starts mid-line', () => {
    const tail = `},"broken":true\n${line({ type: 'user', message: { role: 'user', content: '后来的消息' } })}`
    expect(claudeTail(tail)).toMatchObject({ kind: 'user', text: '后来的消息' })
  })

  it('joins text blocks and ignores tool_use blocks', () => {
    const tail = transcript(line({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'bash' }, { type: 'text', text: '第一段' }, { type: 'text', text: '第二段' }] } }))
    expect(claudeTail(tail)?.text).toBe('第一段 第二段')
  })
})

describe('zcodeOpen', () => {
  const task = (patch: Record<string, unknown> = {}): Parameters<typeof zcodeOpen>[0] =>
    ({ task_id: 't1', title: '', task_status: 'completed', cli_last_outcome: null, handoff_pending: 0, workspace_path: '/w',
      searchable_text: '', root_path: '', created_at: 0, updated_at: 0, archived: 0, ...patch })

  it('treats a completed task as closed', () => {
    expect(zcodeOpen(task()).open).toBe(false)
  })

  it('treats a handoff as open even when completed', () => {
    expect(zcodeOpen(task({ handoff_pending: 1 })).open).toBe(true)
  })

  it('treats a task with no status as open, because it never said it finished', () => {
    expect(zcodeOpen(task({ task_status: null })).open).toBe(true)
    expect(zcodeOpen(task({ task_status: 'running' })).open).toBe(true)
  })
})

describe('dshOpen', () => {
  it('is closed without turns and without an open step', () => {
    expect(dshOpen(undefined).open).toBe(false)
    expect(dshOpen({ turns: [] }).open).toBe(false)
  })

  it('is open while a step never ended', () => {
    expect(dshOpen({ turns: [{ prompt: 'a', response: 'b' }] }, { call: 'x' }).open).toBe(true)
  })

  it('is open when the last turn asked something and got no answer', () => {
    expect(dshOpen({ turns: [{ prompt: '第一轮', response: '答了' }, { prompt: '继续做第二步' }] }).open).toBe(true)
  })

  it('is closed when the last turn has both sides', () => {
    expect(dshOpen({ turns: [{ prompt: '问问', response: '答答' }] }).open).toBe(false)
  })
})

describe('findingId', () => {
  it('embeds origin, session and revision so new activity makes a new id', () => {
    const finding = { origin: 'claude', sessionId: 's1', lastAt: '2026-11-23T10:00:00Z', open: true, reason: '', revision: 'r1' } as SessionFinding
    expect(findingId(finding)).toBe('session:claude:s1:r1')
  })
})

describe('sessionTrigger', () => {
  const finding: SessionFinding = { origin: 'claude', sessionId: 'abc', title: '重构回测', cwd: '/w', lastAt: '2026-11-24T01:00:00.000Z',
    request: '把信号改成幂等', open: true, reason: '最后一条是你发的话，Claude 没有回', revision: 'r1' }

  it('is senderless and belongs to one Thread per Session', () => {
    const trigger = sessionTrigger(finding)
    expect(trigger.source).toBe('agents')
    expect(trigger.actor.id).toBe('')
    expect(trigger.human).toBe(false)
    expect(trigger.threads).toEqual([{ source: 'agents', id: 'claude:abc' }])
  })

  it('keeps the revision in the id, so a new message is a new event', () => {
    expect(sessionTrigger(finding).id).toBe(findingId(finding))
    expect(sessionTrigger({ ...finding, revision: 'r2' }).id).not.toBe(sessionTrigger(finding).id)
  })

  it('states the origin, the reason and the last request', () => {
    const text = sessionTrigger(finding).text
    expect(text).toContain('[claude]')
    expect(text).toContain('重构回测')
    expect(text).toContain('把信号改成幂等')
    expect(text).toContain('没有回')
  })

  it('carries the native ids for the Executor to re-read the Session', () => {
    expect(sessionTrigger(finding).meta).toMatchObject({ origin: 'claude', sessionId: 'abc', cwd: '/w', open: true, revision: 'r1' })
  })
})

describe('claudeRecent', () => {
  const tail = [
    line({ type: 'user', message: { content: '第一步' } }),
    line({ type: 'assistant', message: { content: [{ type: 'text', text: '第一步做完了' }] } }),
    line({ type: 'user', message: { content: '第二步' } }),
  ].join('\n')

  it('returns the newest messages first, so a handoff knows what was already done', () => {
    const [last, before] = claudeRecent(tail, 2)
    expect(last?.text).toBe('第二步')
    expect(before).toMatchObject({ kind: 'assistant', text: '第一步做完了' })
  })

  it('returns fewer when the transcript holds fewer', () => {
    expect(claudeRecent(line({ type: 'assistant', message: { content: [{ type: 'text', text: '只有一条' }] } }), 2)).toHaveLength(1)
  })
})

it('carries the recent turns and the directory into the trigger text', () => {
  const finding: SessionFinding = { origin: 'claude', sessionId: 's', lastAt: '2026-11-24T01:00:00.000Z', request: '继续第二步',
    excerpt: '人：第一步 / AI：第一步做完了 / 人：继续第二步', cwd: '/home/dev/proj', open: true, reason: '没有回', revision: 'r' }
  const text = sessionTrigger(finding).text
  expect(text).toContain('第一步做完了')
  expect(text).toContain('/home/dev/proj')
  expect(text).toContain('最近的对话')
})

describe('zcodeExcerpt', () => {
  it('keeps a short digest whole', () => {
    expect(zcodeExcerpt('问：清理磁盘\n答：用 cleanup-disk 命令')).toBe('问：清理磁盘 答：用 cleanup-disk 命令')
  })

  it('keeps both ends and drops the middle of a long digest', () => {
    const excerpt = zcodeExcerpt(`${'开头'.repeat(200)}${'中间'.repeat(2000)}${'结尾'.repeat(200)}`, 100, 100)
    expect(excerpt).toContain('开头')
    expect(excerpt).toContain('结尾')
    expect(excerpt).toContain('…')
    expect(excerpt?.length).toBeLessThan(300)
  })

  it('returns nothing for an empty digest', () => {
    expect(zcodeExcerpt('   \n ')).toBeUndefined()
  })
})

describe('scan records', () => {
  const open: SessionFinding = { origin: 'claude', sessionId: 'a/b c', title: '重构回测', cwd: '/w', lastAt: '2026-11-24T01:00:00.000Z',
    request: '把信号改成幂等', excerpt: '人：重构回测 / AI：已定位', open: true, reason: '最后一条是你发的话，Claude 没有回', revision: 'r1' }
  const closed: SessionFinding = { ...open, origin: 'zcode', sessionId: 'z1', open: false, reason: 'ZCode 任务已完成', excerpt: undefined }

  it('names a record file after its origin and Session, without path characters', () => {
    expect(sessionFileName(open)).toBe('claude-a-b-c.md')
  })

  it('gives one Session everything needed to pick it up by hand', () => {
    const text = renderSessionRecord(open)
    expect(text).toContain('[claude] 重构回测')
    expect(text).toContain('未收尾')
    expect(text).toContain('claude:a/b c')
    expect(text).toContain('/w')
    expect(text).toContain('把信号改成幂等')
    expect(text).toContain('接手 `claude:a/b c`')
  })

  it('marks a finished Session as such instead of asking for action', () => {
    expect(renderSessionRecord(closed)).toContain('已收尾 — ZCode 任务已完成')
  })

  it('indexes the scan with open Sessions first and links to each record', () => {
    const index = renderScanIndex({ at: '2026-11-24T01:00:00.000Z', mode: 'manual', lookedBackHours: 0, scanned: 2, open: [open] }, [open, closed])
    expect(index).toContain('共 2 个会话，1 个未收尾')
    expect(index).toContain('手动（回看 全部历史）')
    expect(index.indexOf('## 未收尾')).toBeLessThan(index.indexOf('## 已收尾'))
    expect(index).toContain('sessions/claude-a-b-c.md')
  })
})

describe('zcodeReportable', () => {
  it('drops the placeholder rows a failed creation leaves: no title and no timestamps', () => {
    expect(zcodeReportable({ title: '', created_at: 0, updated_at: 0, archived: 0 })).toBe(false)
  })

  it('drops archived tasks, which are put away on purpose', () => {
    expect(zcodeReportable({ title: '旧任务', created_at: 1, updated_at: 2, archived: 1 })).toBe(false)
  })

  it('keeps a real task even without a status', () => {
    expect(zcodeReportable({ title: 'Selection side chat', created_at: 1, updated_at: 2, archived: 0 })).toBe(true)
  })
})

describe('scanDsh', () => {
  it('skips a subagent Session, which DSH refuses to prompt from outside', async () => {
    const { mkdtemp, mkdir, writeFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const home = await mkdtemp(join(tmpdir(), 'dsh-home-'))
    const dir = join(home, 'sessions', 'ws', 'child-1')
    await mkdir(dir, { recursive: true })
    // The header is where a delegate Session says so; the cache rows cannot tell them apart.
    const header = JSON.stringify({ type: 'session', version: 4, id: 'child-1', origin: 'subagent', parentSession: 'parent-1' })
    const zlib = await import('node:zlib')
    await writeFile(join(dir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(header + '\n')))
    await mkdir(join(home, 'storages/session_projcache/sessions'), { recursive: true })
    await writeFile(join(home, 'storages/session_projcache/sessions/child-1.json'),
      JSON.stringify({ record: { rows: { turnOutline: { val: { turns: [{ prompt: '要做的事', response: '' }] } },
        sessionStats: { val: { openStep: null } } } } }))
    const findings = await scanDsh({ origins: ['dsh'], lookbackHours: 0, manual: false, exclude: [], dshHome: home,
      dshRoot: '', claudeRoot: '', zcodeDb: '', reportDir: '', idleMinutes: 0 } as never)
    expect(findings).toEqual([])
  })
})
