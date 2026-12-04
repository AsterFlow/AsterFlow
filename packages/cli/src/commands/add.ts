import { exec } from 'child_process'
import { existsSync } from 'fs'
import { readFile, writeFile } from 'fs/promises'
import { join, resolve } from 'path'
import { promisify } from 'util'
import { EnvGenerator } from '../generators/EnvGenerator'
import { ProjectPlan } from '../generators/ProjectPlan'
import { ProjectWriter } from '../generators/ProjectWriter'
import { FS_GENERATED, FS_SCRIPTS } from '../generators/packageJson'
import { isGitignored, writeGitignore } from '../helpers/copyTemplate'
import { CLI_VERSION, otherMajor, resolveAsterflowVersion } from '../helpers/npmVersion'
import { EntryGenerator } from '../generators/appEntry'
import { ADAPTER_REGISTRY } from '../registry/adapters'
import { pluginCatalog } from '../registry/catalog/PluginCatalog'
import { log } from '../utils/log'
import { detectPackageManager, installCommand } from '../utils/packageManager'
import type { AddOptions, PackageShape } from '../types/commands'
import type { AdapterDefinition } from '../types/registry'

const execAsync = promisify(exec)

/** Frameworks that 2.x had an adapter for. */
const REMOVED_ADAPTERS = ['express', 'fastify']

/** Project adapter: the runtime of the `start` script; without one, Node for an Express or Fastify project, otherwise Bun. */
function detectAdapter(pkg: PackageShape, removed: string[]): AdapterDefinition {
  const runtime = /^(node|bun)\b/.exec(pkg.scripts?.start ?? '')?.[1]
  return ADAPTER_REGISTRY[runtime ?? (removed.length > 0 ? 'node' : 'bun')]!
}

const MIGRATION_GUIDE = 'https://github.com/AsterFlow/AsterFlow/blob/main/docs/migration/2.x-to-3.0.md'

/** Plugins whose arrival changes the code of examples that already exist. */
const RERENDERS_EXAMPLES = ['rate-limit', 'csrf']

const NODE_ENV_HINT = 'Node does not load .env by itself: import ./lib/env first in src/index.ts (it calls process.loadEnvFile, Node 20.12 or later). Real environment variables also work.'

export async function runAdd({ names, directory, examples = true, dryRun = false, install = true }: AddOptions): Promise<void> {
  const targetDir = resolve(directory ?? '.')
  const pkgPath = join(targetDir, 'package.json')

  const requested = [names].flat().flatMap((value) => value.split(/[\s,]+/)).map((name) => name.trim()).filter(Boolean)
  if (requested.length === 0) {
    log.error('No plugin names given. Usage: asterflow add fs,multipart')
    process.exitCode = 1
    return
  }

  const unknown = requested.filter((id) => !pluginCatalog.get(id))
  if (unknown.length > 0) {
    log.error(`Unknown plugin${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}`)
    log.step(`Available plugins: ${pluginCatalog.ids.join(', ')}`)
    process.exitCode = 1
    return
  }

  if (!existsSync(pkgPath)) {
    log.error(`No package.json found at ${pkgPath}. Run this from an AsterFlow project (or \`asterflow init\` first).`)
    process.exitCode = 1
    return
  }

  let pkg: PackageShape
  try {
    pkg = JSON.parse(await readFile(pkgPath, 'utf-8'))
  } catch (error) {
    log.error(`${pkgPath} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
    return
  }

  const core = pkg.dependencies?.asterflow ?? pkg.devDependencies?.asterflow ?? pkg.peerDependencies?.asterflow
  const major = core === undefined ? undefined : otherMajor(core)
  if (major !== undefined) {
    log.error(`This project uses asterflow ${core}, and this is @asterflow/cli ${CLI_VERSION}: its plugins do not run on another major version. Nothing was written.`)
    log.step(`For the version you have: npx @asterflow/cli@${major} add ${requested.join(' ')}`)
    log.step(`To update the project first: ${MIGRATION_GUIDE}`)
    process.exitCode = 1
    return
  }

  const deps = pkg.dependencies ?? {}
  const existing = pluginCatalog.all().filter((spec) => deps[spec.packageName]).map((spec) => spec.id)
  const removed = REMOVED_ADAPTERS.filter((name) => deps[name])
  const adapter = detectAdapter(pkg, removed)
  // Not an error: the project may keep its old server next to the app while it migrates.
  if (removed.length > 0) log.warn(`This project depends on ${removed.join(' and ')}, which AsterFlow 3 has no adapter for: the generated entry uses adapters.${adapter.id}. See ${MIGRATION_GUIDE}`)

  const plan = new ProjectPlan({ adapter, pluginIds: requested, existingPluginIds: existing, examples })
  const alreadyPresent = requested.filter((id) => existing.includes(id))
  const toAdd = plan.plugins

  for (const note of plan.notes()) log.info(note)

  // Everything this run adds to package.json (plugins + what the generated files import).
  const newDeps: Record<string, string> = {}
  if (toAdd.length > 0) {
    const resolvedVersions = await Promise.all(toAdd.map((spec) => resolveAsterflowVersion(spec.packageName)))
    toAdd.forEach((spec, index) => { newDeps[spec.packageName] = resolvedVersions[index]! })
  }
  for (const [name, version] of Object.entries(await plan.extraDependencyVersions())) {
    if (!deps[name]) newDeps[name] = version
  }
  const packages = Object.keys(newDeps)
  const addsFs = toAdd.some((spec) => spec.id === 'fs')
  const newScripts = addsFs ? Object.entries(FS_SCRIPTS).filter(([name]) => !pkg.scripts?.[name]) : []
  if (addsFs) {
    pkg.scripts = { ...pkg.scripts, ...Object.fromEntries(newScripts) }
    // The scripts run it.
    if (!deps['@asterflow/cli'] && !pkg.devDependencies?.['@asterflow/cli']) {
      pkg.devDependencies = { ...pkg.devDependencies, '@asterflow/cli': await resolveAsterflowVersion('@asterflow/cli') }
      packages.push('@asterflow/cli (dev)')
    }
  }
  if (packages.length > 0) {
    pkg.dependencies = Object.fromEntries(Object.entries({ ...deps, ...newDeps }).sort(([a], [b]) => a.localeCompare(b)))
  }

  if (alreadyPresent.length > 0) {
    log.warn(`Already present, skipped: ${alreadyPresent.map((id) => pluginCatalog.get(id)!.packageName).join(', ')}`)
  }

  // Files: examples and support files never overwrite; .env/.env.example only gain new keys.
  const writer = new ProjectWriter(targetDir, { overwrite: false, dryRun })
  const exampleCopies: string[] = []
  const report = (results: Awaited<ReturnType<ProjectWriter['writeAll']>>): void => {
    for (const result of results) {
      if (result.outcome === 'example') exampleCopies.push(result.path)
      if (result.outcome === 'unchanged') log.step(`${result.path} already up to date`)
      else if (result.outcome === 'example') log.warn(`${result.path.replace(/\.example$/, '')} exists - wrote ${result.path} instead`)
      else if (result.outcome === 'dry-run') log.step(`would write ${result.path}`)
      else log.success(`Created ${result.path}`)
    }
  }
  report(await writer.writeAll(plan.exampleFiles()))

  // Existing examples rendered with the new context (e.g. `.rateLimit(...)`),
  // written as `<file>.example` - never over the user's file.
  const full = new ProjectPlan({ adapter, pluginIds: [...existing, ...plan.plugins.map((spec) => spec.id)], examples })
  if (examples && toAdd.some((spec) => RERENDERS_EXAMPLES.includes(spec.id))) {
    const own = new Set(plan.examples.map((example) => example.id))
    const previous = full.examples.filter((example) => !own.has(example.id) && existsSync(join(targetDir, example.file(full.ctx))))
    if (previous.length > 0) {
      log.info(`Existing examples could use ${toAdd.filter((spec) => RERENDERS_EXAMPLES.includes(spec.id)).map((spec) => spec.id).join(', ')} - compare with the *.example copies:`)
      report(await writer.writeAll(previous.map((example) => ({ path: example.file(full.ctx), content: example.render(full.ctx) }))))
    }
  }

  const vars = plan.envVars
  const env = new EnvGenerator()
  const envFiles: Array<[string, boolean]> = [['.env.example', false], ['.env', true]]
  const gitignorePath = join(targetDir, '.gitignore')
  const envIgnored = existsSync(gitignorePath) && isGitignored(await readFile(gitignorePath, 'utf-8'), '.env')
  for (const [file, local] of vars.length === 0 ? [] : envFiles) {
    const path = join(targetDir, file)
    // Real secrets only go to a file git will not pick up.
    if (local && !existsSync(path) && !envIgnored) {
      log.warn('No .env was written because .gitignore does not list it: add `.env` there, copy .env.example to .env and replace the placeholder secrets.')
      continue
    }
    const current = existsSync(path) ? await readFile(path, 'utf-8') : ''
    const next = env.merge(current, vars, local)
    if (next === current) continue
    if (dryRun) log.step(`would update ${file}`)
    else {
      await writeFile(path, next)
      log.success(`Updated ${file}: ${vars.map((spec) => spec.name).join(', ')}`)
    }
  }

  if (addsFs) {
    if (dryRun) log.step(`would list in .gitignore: ${FS_GENERATED.join(', ')}`)
    else await writeGitignore(gitignorePath, FS_GENERATED, { template: false })
    for (const [name, command] of Object.entries(FS_SCRIPTS)) {
      const current = pkg.scripts?.[name]
      if (current !== command) log.warn(`The \`${name}\` script exists: add \`${command}\` to it, so that the route manifest is written before it is used.`)
    }
  }

  if (packages.length > 0) {
    if (newScripts.length > 0) packages.push(...newScripts.map(([name]) => `${name} script`))
    if (dryRun) {
      log.step(`would add to package.json: ${packages.join(', ')}`)
    } else {
      await writeFile(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`)
      log.success(`Added to package.json: ${packages.join(', ')}`)

      if (install) {
        // package.json already has the right ranges; installing by name would resolve `latest`.
        const command = installCommand(detectPackageManager(targetDir))
        log.info(`Installing (${command})...`)
        try {
          await execAsync(command, { cwd: targetDir })
          log.success('Dependencies installed.')
        } catch (error) {
          process.exitCode = 1
          log.error(`Install failed - run manually: ${command}`)
          log.step(error instanceof Error ? error.message : String(error))
        }
      }
    }
  }

  // Final summary: the *.example copies are easy to forget between `add` runs.
  const summarize = (): void => {
    if (exampleCopies.length > 0) log.info(`${exampleCopies.length} *.example file(s) written - diff and delete them: ${exampleCopies.join(', ')}`)
  }
  if (toAdd.length === 0) return summarize()

  // Reference entry with every plugin (and the present examples) for the user to compare.
  const present = full.examples.filter((example) => existsSync(join(targetDir, example.file(full.ctx))) || plan.examples.includes(example))
  const reference = new ProjectPlan({ adapter, pluginIds: full.plugins.map((spec) => spec.id), examples: present.map((example) => example.id) })
  log.info(`Wire it up in src/index.ts (${adapter.label}; plugin imports before the routes) - full reference entry:`)
  const support = full.exampleFiles().filter((file) => file.path === 'src/lib/env.ts' && !plan.exampleFiles().some((own) => own.path === file.path))
  report(await writer.writeAll([...support, { path: 'src/index.ts', content: new EntryGenerator().render(reference) }]))
  for (const line of EntryGenerator.envImport(plan)) log.step(`${line}  (first import of the file)`)
  for (const spec of plan.plugins) {
    log.step(spec.importLine())
    for (const line of spec.entryImports(plan.ctx)) log.step(line)
    log.step(`app.${spec.useCall(plan.ctx)}`)
    for (const note of [spec.usageNote, ...spec.notes]) log.step(note)
  }
  if (addsFs) {
    log.step('import \'./routes.gen\'  (last import: it registers the routes; without it the app does not start)')
    log.step('Run `asterflow generate` to write src/routes.gen.ts. predev and prebuild also do it.')
  } else if (plan.examples.length > 0) {
    if (plan.usesFs) log.step('Run `asterflow generate` to register the new example routes.')
    else for (const example of plan.examples) log.step(`import { ${example.exportName} } from './examples/${example.exportName}'  ->  app.controller(${example.exportName})`)
  }
  if (plan.envVars.length > 0 && adapter.id === 'node') log.step(NODE_ENV_HINT)
  summarize()
}
