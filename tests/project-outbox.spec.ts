import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { alerts, dayKey, digestDue, enqueue, fileSafe } from '../src/sources/project/outbox.ts'

const dirs: string[] = []
const fresh = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'outbox-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })

describe('fileSafe', () => {
  it('turns a message id into a readable, safe file name', () => {
    expect(fileSafe('alert:healthcheck:stale:9')).toBe('alert-healthcheck-stale-9')
    expect(fileSafe('digest:2026-11-23')).toBe('digest-2026-11-23')
  })
})

describe('dayKey', () => {
  it('uses the local calendar day', () => {
    expect(dayKey(new Date(2026, 10, 23, 0, 5))).toBe('2026-11-23')
    expect(dayKey(new Date(2026, 10, 23, 23, 55))).toBe('2026-11-23')
  })
})

describe('digestDue', () => {
  const at = (hour: number): Date => new Date(2026, 10, 23, hour, 30)

  it('is not due before the configured hour', () => {
    expect(digestDue(at(7), undefined, 8)).toBe(false)
  })

  it('is due once the hour has passed and today has none', () => {
    expect(digestDue(at(8), undefined, 8)).toBe(true)
    expect(digestDue(at(8), '2026-11-22', 8)).toBe(true)
  })

  it('is not due twice on the same day', () => {
    expect(digestDue(at(23), '2026-11-23', 8)).toBe(false)
  })

  it('is due again the next day', () => {
    expect(digestDue(new Date(2026, 10, 24, 9, 0), '2026-11-23', 8)).toBe(true)
  })
})

describe('alerts', () => {
  const change = (type: string, object: string, text = ''): Parameters<typeof alerts>[0][number] =>
    ({ type, object, to: 'next', at: '2026-11-23T00:00:00.000Z', text })

  it('keeps a deploy change and a failed health-check run', () => {
    const found = alerts([change('deploy', 'version'),
      change('healthcheck', 'run', '体检跑了一次：2 个页面失败、3 个接口失败')], '2026-11-23T00:00:00.000Z')
    expect(found.map(message => message.id)).toEqual(['alert:deploy:version:next', 'alert:healthcheck:run:next'])
  })

  it('keeps a clean health-check run quiet: a pass is not news', () => {
    expect(alerts([change('healthcheck', 'run', '体检跑了一次：0 个页面失败、0 个接口失败')], '2026-11-23T00:00:00.000Z')).toEqual([])
  })

  it('keeps staleness, but not routine milestones or bug counts', () => {
    const found = alerts([change('healthcheck', 'stale'), change('milestone', 'x'), change('bugs', 'open')], '2026-11-23T00:00:00.000Z')
    expect(found.map(message => message.kind)).toEqual(['alert'])
    expect(found[0]?.id).toBe('alert:healthcheck:stale:next')
  })
})

describe('enqueue', () => {
  it('writes the message and its report', async () => {
    const dir = await fresh()
    const queued = await enqueue(dir, { id: 'digest:2026-11-23', kind: 'digest', text: 'hello', at: '2026-11-23T00:00:00.000Z' }, '# report')
    expect(queued).toBe(true)
    const message = JSON.parse(await readFile(join(dir, 'digest-2026-11-23.json'), 'utf8')) as { text: string; file: string }
    expect(message.text).toBe('hello')
    expect(message.file).toBe(join(dir, 'digest-2026-11-23.md'))
    expect(await readFile(message.file, 'utf8')).toBe('# report')
  })

  it('refuses to queue the same id twice, so a slow relay is not given two digests', async () => {
    const dir = await fresh()
    const message = { id: 'alert:deploy:version:1.1.0', kind: 'alert' as const, text: 'x', at: '2026-11-23T00:00:00.000Z' }
    expect(await enqueue(dir, message)).toBe(true)
    expect(await enqueue(dir, message)).toBe(false)
  })

  it('creates the directory when it does not exist yet', async () => {
    const dir = join(await fresh(), 'nested', 'outbox')
    expect(await enqueue(dir, { id: 'a', kind: 'alert', text: 'x', at: '2026-11-23T00:00:00.000Z' })).toBe(true)
    expect(JSON.parse(await readFile(join(dir, 'a.json'), 'utf8'))).toMatchObject({ id: 'a' })
  })

  it('leaves an unrelated file alone', async () => {
    const dir = await fresh()
    await writeFile(join(dir, 'README.md'), 'keep')
    await enqueue(dir, { id: 'b', kind: 'alert', text: 'x', at: '2026-11-23T00:00:00.000Z' })
    expect(await readFile(join(dir, 'README.md'), 'utf8')).toBe('keep')
  })
})
