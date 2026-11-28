/**
 * Runs one Session scan and prints it. Read-only.
 *   node src/sources/agents/cli.ts [--lookback 24] [--json] [--home ~/.dsh]
 */
import { homedir } from 'node:os'
import { collectSessions } from './collect.ts'
import { findingId } from './schema.ts'

const argv = process.argv.slice(2)
const flag = (name: string, fallback: string): string => {
  const index = argv.indexOf(`--${name}`)
  const value = index >= 0 ? argv[index + 1] : undefined
  return value ?? fallback
}

const findings = await collectSessions({
  claudeRoot: join(homedir(), '.claude'),
  zcodeDb: join(homedir(), '.zcode/v2/tasks-index.sqlite'),
  dshHome: join(homedir(), '.dsh'),
  now: new Date(),
  lookbackHours: Number(flag('lookback', '24')),
  exclude: [flag('exclude', '')].filter(Boolean),
})

function join(...parts: string[]): string { return parts.filter(Boolean).join('/').replace(/\/+/g, '/') }

if (argv.includes('--json')) process.stdout.write(`${JSON.stringify(findings, null, 2)}\n`)
else {
  const open = findings.filter(finding => finding.open)
  process.stdout.write(`共 ${String(findings.length)} 个会话，其中 ${String(open.length)} 个未完成\n`)
  for (const finding of open) {
    process.stdout.write(`- [${finding.origin}] ${finding.title ?? finding.sessionId}\n`)
    process.stdout.write(`    ${finding.lastAt} · ${finding.reason}${finding.cwd ? ` · ${finding.cwd}` : ''}\n`)
    if (finding.request) process.stdout.write(`    最后一句：${finding.request.slice(0, 120)}\n`)
    process.stdout.write(`    id: ${findingId(finding)}\n`)
  }
}
