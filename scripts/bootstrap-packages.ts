/**
 * First publication of packages that npm does not have yet. Trusted publishing is
 * configured on an existing package, so each new name needs one manual publish:
 * an empty `0.0.0-bootstrap.0` without code, deprecated right away.
 *
 * Run it on your machine, logged in to npm (`npm login`) with two-factor
 * authentication. See "First publication" in docs/releasing.md.
 *
 * Usage: `bun run scripts/bootstrap-packages.ts [--yes]`
 * Without `--yes` it only prints what it would run. Commands that fail are listed at
 * the end; a package that is already on npm is skipped when the script runs again.
 */
import { spawnSync } from 'child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { parseArgs } from 'util'
import { Registry } from './release/Registry'
import { Workspace } from './release/Workspace'

const VERSION = '0.0.0-bootstrap.0'
const REPOSITORY = 'AsterFlow/AsterFlow'

const { values } = parseArgs({
  options: {
    help: { type: 'boolean', short: 'h', default: false },
    yes: { type: 'boolean', default: false },
    registry: { type: 'string', default: 'https://registry.npmjs.org' }
  }
})

if (values.help) {
  console.log(`First publication of the packages npm does not have yet. See "First publication" in docs/releasing.md.

Usage: bun run scripts/bootstrap-packages.ts [--yes] [--registry <url>]

  --yes             Publish and deprecate an empty ${VERSION} of each missing package and trust
                    the release workflow. Without it the commands are only printed.
  --registry <url>  npm registry (default: https://registry.npmjs.org)
  -h, --help        Show this text`)
  process.exit(0)
}

const registry = new Registry(values.registry)
const names = new Workspace().packages.map(({ name }) => name)
const known = await Promise.all(names.map(async (name) => await registry.read(name) !== undefined))
const missing = names.filter((_, index) => !known[index])

const failed: string[] = []

console.log(missing.length > 0 ? `Not on npm yet: ${missing.join(', ')}` : 'Every package is already on npm.')

for (const name of missing) {
  console.log(`\n# ${name}`)
  const directory = mkdtempSync(join(tmpdir(), 'asterflow-bootstrap-'))
  try {
    writeFileSync(join(directory, 'package.json'), JSON.stringify({
      name,
      version: VERSION,
      description: 'Placeholder. The first real version is published by the AsterFlow release workflow.',
      license: 'MIT',
      repository: { type: 'git', url: `git+https://github.com/${REPOSITORY}.git` }
    }, null, 2))
    if (!npm(['publish', '--access', 'public', '--tag', 'bootstrap'], directory)) continue
    npm(['deprecate', `${name}@${VERSION}`, `Placeholder without code. Install ${name}@next or a later version.`])
    npm(['trust', 'github', name, '--repo', REPOSITORY, '--file', 'publish.yml', '--env', 'npm-publish', '--allow-publish', '--yes'])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

if (missing.length > 0 && !values.yes) console.log('\nNothing was published. Run again with --yes to do it.')
if (failed.length > 0) {
  console.error(`\nThese commands failed. Run the "publish" ones through this script again and the others by hand:\n${failed.join('\n')}`)
  process.exit(1)
}

/** Runs npm in the terminal, so that it can ask for the one-time password. @returns Whether it worked. */
function npm(args: string[], cwd = process.cwd()): boolean {
  const command = [...args, '--registry', values.registry]
  const text = `npm ${command.map((arg) => arg.includes(' ') ? JSON.stringify(arg) : arg).join(' ')}`
  console.log(text)
  if (!values.yes) return true
  const ok = spawnSync('npm', command, { cwd, stdio: 'inherit' }).status === 0
  if (!ok) failed.push(text)
  return ok
}
