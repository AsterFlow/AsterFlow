/**
 * Checks the internal dependencies of every workspace: they must be written
 * `workspace:*`. Bun does not match a path (`workspace:../router`) against a
 * prerelease, so `bun install` would fail during a beta. Also checks that the
 * packages share one version, that `publish/` has no `workspace:` left and that
 * the development workspaces (`benchmark`, `dev/*`) are private.
 *
 * Usage: `bun run scripts/check-workspaces.ts [--fix]`
 */
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { Workspace } from './release/Workspace'
import { DEPENDENCY_FIELDS, isInternal, readManifest, readPublishedPackages, repoRoot } from './utils'

const fix = process.argv.includes('--fix')
const problems: string[] = []

const workspace = new Workspace()
/** Never built nor published: `Workspace` does not list them. */
const development = ['benchmark', ...[...new Bun.Glob('dev/*/package.json').scanSync(repoRoot)].map(dirname)]
const directories = [...workspace.packages.map(({ path }) => path), ...development].filter((path) => existsSync(join(repoRoot, path, 'package.json')))

for (const directory of directories) {
  const file = join(repoRoot, directory, 'package.json')
  const manifest = readManifest(join(repoRoot, directory))
  let source = readFileSync(file, 'utf-8')
  if (development.includes(directory) && !manifest.private) problems.push(`${directory}: a development workspace needs "private": true`)

  for (const field of DEPENDENCY_FIELDS) {
    for (const [name, range] of Object.entries(manifest[field] ?? {})) {
      const expected = isInternal(name) ? range === 'workspace:*' : !range.startsWith('workspace:')
      if (expected) continue
      if (fix && isInternal(name)) source = source.replaceAll(`"${name}": "${range}"`, `"${name}": "workspace:*"`)
      else problems.push(`${directory}: ${field}.${name} is "${range}", expected ${isInternal(name) ? '"workspace:*"' : 'a version range'}`)
    }
  }
  if (fix) writeFileSync(file, source)
}

try {
  void workspace.version
} catch (error) {
  problems.push((error as Error).message)
}

for (const { path, manifest } of readPublishedPackages()) {
  if (JSON.stringify(manifest).includes('"workspace:')) problems.push(`${path}/package.json still has workspace: ranges, run the build again`)
}

if (problems.length > 0) {
  console.error(problems.join('\n'))
  process.exit(1)
}
console.log(`${directories.length} workspaces checked.`)
