/**
 * Checks the built packages in `publish/` the way npm users will load them:
 * publint for all of them and Are The Types Wrong for the libraries. The commands
 * need their dependencies installed, so `smoke-packages.ts` runs them.
 *
 * Usage: `bun run build && bun run scripts/verify-packages.ts`
 */
import { execFileSync } from 'child_process'
import { join } from 'path'
import { isCommandOnly, readPublishedPackages, repoRoot, type PublishedPackage } from './utils'

const packages = readPublishedPackages().sort((a, b) => a.manifest.name.localeCompare(b.manifest.name))
if (packages.length === 0) {
  console.error('publish/ has no packages. Run "bun run build" first.')
  process.exit(1)
}

const failures: string[] = []
for (const entry of packages) {
  console.log(`\n# ${entry.manifest.name}`)
  try {
    run('publint', [entry.path, '--strict'])
    if (!isCommandOnly(entry.manifest)) verifyTypes(entry)
  } catch {
    failures.push(entry.manifest.name)
  }
}

if (failures.length > 0) {
  console.error(`\nPackages with problems: ${failures.join(', ')}`)
  process.exit(1)
}
console.log(`\n${packages.length} packages checked.`)

function verifyTypes({ path }: PublishedPackage): void {
  // esbuild annotates the CJS bundle with `module.exports = {...}` so that Node finds the
  // names. attw reads it as `export =` and reports every package with a default export.
  run('attw', ['--pack', path, '--profile', 'node16', '--ignore-rules', 'false-export-default'])
}

function run(command: string, args: string[]): void {
  execFileSync(join(repoRoot, 'node_modules/.bin', command), args, { cwd: repoRoot, stdio: 'inherit' })
}
