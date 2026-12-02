/**
 * Links the packages of this repository into another project, to try the current
 * source there without publishing a version or changing its `package.json`.
 *
 * 1. `bun run build.ts` writes `publish/<pkg>`
 * 2. `bun link` in each `publish/<pkg>`
 * 3. `bun link <pkg>` in the project
 * 4. symlinks in `publish/node_modules` (explained below)
 *
 * Usage: `bun run scripts/link-local.ts [project] [--no-build]`
 * `--no-build` reuses the current `publish/`.
 */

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

/** Creates or replaces `publish/node_modules/<name>` as a relative symlink to `source`. */
function linkModule(name: string, source: string): string {
  const target = join(modulesDir, ...name.split('/'))
  mkdirSync(dirname(target), { recursive: true })
  rmSync(target, { recursive: true, force: true })
  const relativeSource = relative(dirname(target), source)
  symlinkSync(relativeSource, target, 'dir')
  return relativeSource
}

/** Removes the copies npm nested under linked packages of the project; its normal installs stay intact. */
function removeConsumerNestedInstalls(consumer: string): void {
  const consumerModules = join(consumer, 'node_modules')
  for (const entry of existsSync(consumerModules) ? readdirSync(consumerModules) : []) {
    const entryPath = join(consumerModules, entry)
    const candidates = entry.startsWith('@') ? readdirSync(entryPath).map((sub) => join(entryPath, sub)) : [entryPath]
    for (const candidate of candidates) {
      const nested = join(candidate, 'node_modules')
      if (!existsSync(nested) || !lstatSync(candidate).isSymbolicLink()) continue
      rmSync(nested, { recursive: true, force: true })
      console.log(`  ${OK} removed ${relative(consumer, nested)}`)
    }
  }
}

/**
 * Points the external dependencies (zod, for example) in `publish/node_modules`
 * to the ones of the project. Otherwise the linked declarations resolve the copy
 * of this repository while the project resolves its own, and TypeScript sees two
 * different types for the same package ("TS2589: Type instantiation is
 * excessively deep").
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
      console.log(`  ${WARN} ${name} not found in the project, skipped`)
      continue
    }
    linkModule(name, source)
    console.log(`  ${OK} ${name} -> ${relative(publishDir, source)} (project)`)
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const consumerArg = args.find((arg) => !arg.startsWith('--'))
  const consumer = consumerArg ? resolve(process.cwd(), consumerArg) : ''

  if (args.includes('--no-build')) {
    console.log(`${CLI} 1/4 - build skipped (--no-build)`)
  } else {
    console.log(`${CLI} 1/4 - building the packages`)
    await run('bun run build.ts', repoRoot)
  }

  const packages = readPublishedPackages()
  if (packages.length === 0) {
    console.error(`\x1b[31mNo built package in ${publishDir}\x1b[0m`)
    process.exit(1)
  }

  console.log(`\n${CLI} 2/4 - bun link in the packages`)
  for (const { path, manifest } of packages) {
    await run('bun link', path)
    console.log(`  ${OK} bun link ${manifest.name}`)
  }

  if (consumer) {
    console.log(`\n${CLI} 3/4 - linking in the project: ${consumer}`)
    for (const { manifest } of packages) {
      await run(`bun link ${manifest.name}`, consumer)
      console.log(`  ${OK} bun link ${manifest.name} (project)`)
    }
  } else {
    console.log(`\n${WARN} 3/4 - no project given; usage: bun run scripts/link-local.ts <path>`)
  }

  // This comes after the links because `bun link` installs the declared dependencies
  // again, which puts old npm copies in `publish/<pkg>/node_modules`. TypeScript would
  // then see two copies of `@asterflow/router` and pick the old one.
  console.log(`\n${CLI} 4/4 - removing nested npm copies`)
  for (const { path } of packages) {
    const nested = join(path, 'node_modules')
    if (!existsSync(nested)) continue
    rmSync(nested, { recursive: true, force: true })
    console.log(`  ${OK} removed ${relative(repoRoot, nested)}`)
  }

  // `publish/node_modules/<pkg>` -> `publish/<dir>`. The project reaches `publish/<pkg>`
  // through a symlink, and imports are resolved from the real path of the importing file.
  // Without these links, `publish/adapter/dist/...` would find `@asterflow/request` in the
  // root `node_modules`, which points to the source, without `dist/`. The build keeps this folder.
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

  console.log(`\n${OK} Linked. No version changed and nothing was published.`)
}

main().catch((error) => {
  console.error('Linking failed:', error)
  process.exit(1)
})
