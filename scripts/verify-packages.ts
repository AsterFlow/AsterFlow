// Valida os pacotes publicados em `publish/` com publint e Are The Types Wrong.
// Uso: bun run scripts/verify-packages.ts (rode `bun run build` antes).

import { execFileSync } from 'child_process'
import { existsSync, readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { publishDir, readPublishedPackages, repoRoot } from './utils'

if (!existsSync(publishDir)) {
  console.error('publish/ não encontrado. Rode `bun run build` antes.')
  process.exit(1)
}

const packages = readPublishedPackages().sort((a, b) => a.manifest.name.localeCompare(b.manifest.name))

// O bundle CJS do esbuild anota `module.exports = {...}` para tree-shaking;
// o attw interpreta isso como `export =` e reporta um falso positivo em todo
// pacote de `plugins/`, porque todos exportam o plugin como `default`.
const FALSE_EXPORT_DEFAULT_PACKAGES = new Set(
  readdirSync(join(repoRoot, 'plugins'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(repoRoot, 'plugins', entry.name, 'package.json')))
    .map((entry) => (JSON.parse(readFileSync(join(repoRoot, 'plugins', entry.name, 'package.json'), 'utf-8')) as { name: string }).name)
)

const failures: string[] = []

for (const { path, manifest: { name } } of packages) {
  console.log(`\n# ${name}`)

  const ignoreRules = FALSE_EXPORT_DEFAULT_PACKAGES.has(name)
    ? ['--ignore-rules', 'false-export-default']
    : []

  try {
    run('publint', [path, '--strict'])
    run('attw', ['--pack', path, '--profile', 'node16', ...ignoreRules])
  } catch {
    failures.push(name)
  }
}

if (failures.length > 0) {
  console.error(`\nPacotes com falha: ${failures.join(', ')}`)
  process.exit(1)
}

console.log(`\n${packages.length} pacotes validados.`)

function run(command: string, args: string[]): void {
  const executable = process.platform === 'win32' ? `${command}.cmd` : command
  execFileSync(executable, args, { cwd: repoRoot, stdio: 'inherit' })
}
