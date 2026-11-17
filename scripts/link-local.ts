// Link local entre o monorepo AsterFlow e um projeto consumidor.
//
// Objetivo: usar o framework local (fonte atual) sem publicar versão e sem
// alterar o `package.json` do consumidor (continua `^2.2.0`).
//
// Passos:
//  1. `bun run build.ts`  -> gera `publish/<pkg>` (dist + types)
//  2. `bun link` em cada `publish/<pkg>` (registra no store global)
//  3. `bun link <pkg>` no consumidor
//  4. symlinks em `publish/node_modules` (ver abaixo)
//
// Uso: bun run scripts/link-local.ts [caminho-do-consumidor] [--no-build]
//   --no-build  pula o passo 1 (reaproveita o `publish/` atual)

import { exec } from 'child_process'
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, symlinkSync } from 'fs'
import { dirname, join, relative, resolve } from 'path'
import { promisify } from 'util'
import { isInternal, publishDir, readPublishedPackages, repoRoot, type PublishedPackage } from './utils'

const execAsync = promisify(exec)

const CLI = '\x1b[34mCLI\x1b[0m'
const OK = '\x1b[32m✔\x1b[0m'
const WARN = '\x1b[33m!\x1b[0m'

const modulesDir = join(publishDir, 'node_modules')

const run = (command: string, cwd: string) => execAsync(command, { cwd })

/** Cria (ou substitui) `publish/node_modules/<name>` como symlink relativo para `source`. */
function linkModule(name: string, source: string): string {
  const target = join(modulesDir, ...name.split('/'))
  mkdirSync(dirname(target), { recursive: true })
  rmSync(target, { recursive: true, force: true })
  const relativeSource = relative(dirname(target), source)
  symlinkSync(relativeSource, target, 'dir')
  return relativeSource
}

/** Remove cópias aninhadas do npm no consumidor - só sob pacotes que são symlink (link local); installs normais do npm continuam intactos. */
function removeConsumerNestedInstalls(consumer: string): void {
  const consumerModules = join(consumer, 'node_modules')
  for (const entry of existsSync(consumerModules) ? readdirSync(consumerModules) : []) {
    const entryPath = join(consumerModules, entry)
    const candidates = entry.startsWith('@') ? readdirSync(entryPath).map((sub) => join(entryPath, sub)) : [entryPath]
    for (const candidate of candidates) {
      const nested = join(candidate, 'node_modules')
      if (!existsSync(nested) || !lstatSync(candidate).isSymbolicLink()) continue
      rmSync(nested, { recursive: true, force: true })
      console.log(`  ${OK} removido ${relative(consumer, nested)}`)
    }
  }
}

/**
 * Dependências EXTERNAS (zod, @caeljs/tsh) em `publish/node_modules` apontam
 * para as do consumidor. Sem isso, `publish/router/dist/types/*` importa 'zod'
 * e resolve a cópia do monorepo (`AsterFlow/node_modules/zod`), enquanto o
 * consumidor importa a sua (`app/node_modules/zod`): duas identidades de tipo
 * para o MESMO pacote -> o `InferSchema` (que compara `ZodTypeAny` contra
 * `AbstractShape`) acusa "TS2589: Type instantiation is excessively deep".
 */
function linkExternalDependencies(consumer: string, packages: PublishedPackage[]): void {
  const external = new Set(packages.flatMap(({ manifest }) =>
    Object.entries({ ...manifest.dependencies, ...manifest.peerDependencies })
      .filter(([name, version]) => !version.startsWith('workspace:') && !isInternal(name))
      .map(([name]) => name)
  ))

  for (const name of external) {
    const source = join(consumer, 'node_modules', ...name.split('/'))
    if (!existsSync(source)) {
      console.log(`  ${WARN} ${name} não encontrado no consumidor (pulando)`)
      continue
    }
    linkModule(name, source)
    console.log(`  ${OK} ${name} -> ${relative(publishDir, source)} (consumidor)`)
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const consumerArg = args.find((arg) => !arg.startsWith('--'))
  const consumer = consumerArg ? resolve(process.cwd(), consumerArg) : ''

  if (args.includes('--no-build')) {
    console.log(`${CLI} 1/4 - build pulado (--no-build)`)
  } else {
    console.log(`${CLI} 1/4 - build dos pacotes`)
    await run('bun run build.ts', repoRoot)
  }

  const packages = readPublishedPackages()
  if (packages.length === 0) {
    console.error(`\x1b[31mNenhum pacote publicado em ${publishDir}\x1b[0m`)
    process.exit(1)
  }

  console.log(`\n${CLI} 2/4 - bun link dos pacotes`)
  for (const { path, manifest } of packages) {
    await run('bun link', path)
    console.log(`  ${OK} bun link ${manifest.name}`)
  }

  if (consumer) {
    console.log(`\n${CLI} 3/4 - link no consumidor: ${consumer}`)
    for (const { manifest } of packages) {
      await run(`bun link ${manifest.name}`, consumer)
      console.log(`  ${OK} bun link ${manifest.name} (consumidor)`)
    }
  } else {
    console.log(`\n${WARN} 3/4 - consumidor não informado; use: bun run scripts/link-local.ts <caminho>`)
  }

  // A limpeza vem DEPOIS dos links: `bun link` reinstala as dependências
  // declaradas no manifesto, recriando `publish/<pkg>/node_modules` com as
  // cópias do npm (2.2.0 antiga). Sem esta limpeza o TypeScript enxerga
  // DUAS cópias de `@asterflow/router` com o mesmo package ID - a antiga
  // vence e a API nova (`Method.type`) "desaparece" do consumidor.
  console.log(`\n${CLI} 4/4 - limpeza das cópias aninhadas do npm`)
  for (const { path } of packages) {
    const nested = join(path, 'node_modules')
    if (!existsSync(nested)) continue
    rmSync(nested, { recursive: true, force: true })
    console.log(`  ${OK} removido ${relative(repoRoot, nested)}`)
  }

  // `publish/node_modules/<pkg>` -> `publish/<dir>`. O consumidor aponta para
  // `publish/<pkg>` por symlink, e TypeScript/Bun resolvem os imports de um
  // pacote a partir do caminho REAL dele: sem estes links,
  // `publish/adapter/dist/...` importando '@asterflow/request' sobe até
  // `AsterFlow/node_modules/@asterflow/request` -> `packages/request` (fonte,
  // sem `dist/`) e a resolução falha. O build preserva esta pasta.
  rmSync(modulesDir, { recursive: true, force: true })
  for (const { path, manifest } of packages) {
    try {
      console.log(`  ${OK} ${manifest.name} -> ${linkModule(manifest.name, path)}`)
    } catch (error) {
      console.log(`  ${WARN} ${manifest.name}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  if (consumer) {
    removeConsumerNestedInstalls(consumer)
    linkExternalDependencies(consumer, packages)
  }

  console.log(`\n${OK} Link local concluído (versões mantidas; nada publicado).`)
}

main().catch((error) => {
  console.error('Link local falhou:', error)
  process.exit(1)
})
