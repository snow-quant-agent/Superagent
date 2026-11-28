/**
 * Runs one collection and prints it. Usage:
 *   node src/sources/project/cli.ts --repo <checkout> [--plan <plan.yml>] [--engine <url>] [--json|--full]
 * Read-only: the only side effect is stdout.
 */
import { collect } from './collect.ts'
import { renderDigest, renderFull } from './render.ts'

const argv = process.argv.slice(2)
const flag = (name: string): string | undefined => {
  const index = argv.indexOf(`--${name}`)
  return index >= 0 ? argv[index + 1] : undefined
}

const repo = flag('repo')
if (!repo) {
  console.error('usage: cli.ts --repo <checkout> [--plan <plan.yml>] [--engine <url>] [--json|--full]')
  process.exit(2)
}

const snapshot = await collect({ repo, planFile: flag('plan'), engineUrl: flag('engine') })
if (argv.includes('--json')) process.stdout.write(`${JSON.stringify(snapshot, null, 2)}\n`)
else if (argv.includes('--full')) process.stdout.write(`${renderFull(snapshot)}\n`)
else process.stdout.write(`${renderDigest(snapshot)}\n`)
