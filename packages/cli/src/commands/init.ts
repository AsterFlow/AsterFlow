import * as p from '@clack/prompts'
import isCI from 'ci-info'
import { exec } from 'child_process'
import { existsSync } from 'fs'
import { mkdir } from 'fs/promises'
import { basename, dirname, join, resolve } from 'path'
import { promisify } from 'util'
import { FS_GENERATED } from '../generators/packageJson'
import { ProjectGenerator } from '../generators/ProjectGenerator'
import { ProjectPlan } from '../generators/ProjectPlan'
import { ProjectWriter } from '../generators/ProjectWriter'
import { runGenerate } from './generate'
import { copyTemplate, writeGitignore } from '../helpers/copyTemplate'
import { tryGitInit } from '../helpers/git'
import { isFolderEmpty } from '../helpers/isFolderEmpty'
import { isWriteable } from '../helpers/isWriteable'
import { CLI_VERSION } from '../helpers/npmVersion'
import { projectNameFrom, validateProjectName } from '../helpers/validateProjectName'
import { ADAPTER_IDS, ADAPTER_REGISTRY } from '../registry/adapters'
import { CATEGORY_LABELS, pluginCatalog } from '../registry/catalog/PluginCatalog'
import { installCommand, isBunAvailable, resolvePackageManager, scriptCommand } from '../utils/packageManager'
import type { InitOptions } from '../types/commands'

const execAsync = promisify(exec)

const DEFAULTS = {
  // Both plugins, not none: a bare `new AsterFlow()` with no routing story
  // isn't a useful starting point, and these two together are what the
  // example routes below are written to demonstrate.
  plugins: ['fs', 'multipart'],
  install: true,
  git: true
}

function fail(message?: string): void {
  if (message) p.cancel(message)
  process.exitCode = 1
}

const parseIds = (value: string): string[] => value.split(',').map((id) => id.trim()).filter(Boolean)

export async function runInit(options: InitOptions): Promise<void> {
  p.intro(`Create a new AsterFlow project (@asterflow/cli ${CLI_VERSION}${CLI_VERSION.includes('-') ? ', prerelease' : ''})`)

  const targetDir = resolve(options.directory ?? '.')
  const defaultName = projectNameFrom(basename(targetDir))

  if (!(await isWriteable(dirname(targetDir)))) {
    return fail(`The path ${targetDir} is not writable. Check folder permissions and try again.`)
  }

  await mkdir(targetDir, { recursive: true })
  if (!isFolderEmpty(targetDir, basename(targetDir))) return fail()

  // Mirrors create-next-app: any `--flag` on the command line means "don't
  // interrupt with prompts" - fill in documented defaults for whatever
  // wasn't explicitly passed instead. Critical for agents/CI that pass a
  // couple of flags and expect the rest to just work, not hang on a prompt.
  const hasProvidedOptions = process.argv.some((arg) => arg.startsWith('--'))
  const skipPrompts = isCI.isCI || Boolean(options.yes) || hasProvidedOptions
  // Only explain assumed defaults when *some* flags were given but not
  // others - `--yes`/CI mean "just do it", not "explain what you picked".
  const explainDefaults = hasProvidedOptions && !options.yes && !isCI.isCI

  if (options.name) {
    const validation = validateProjectName(options.name)
    if (!validation.valid) {
      return fail(`Invalid project name "${options.name}":\n${validation.problems.map((problem) => `  - ${problem}`).join('\n')}`)
    }
  }

  const name = options.name ?? (skipPrompts ? defaultName : await p.text({
    message: 'Project name',
    placeholder: defaultName,
    defaultValue: defaultName,
    validate: (value) => {
      const validation = validateProjectName(value || defaultName)
      return validation.valid ? undefined : `Invalid project name: ${validation.problems[0]}`
    }
  }))
  if (p.isCancel(name)) return p.cancel('Cancelled.')

  if (options.adapter && !ADAPTER_REGISTRY[options.adapter]) {
    return fail(`Unknown adapter "${options.adapter}". Available: ${ADAPTER_IDS.join(', ')}`)
  }

  const packageManager = resolvePackageManager(options.packageManager, targetDir)
  // Someone who came through npm, pnpm or yarn may not have Bun at all.
  const defaultAdapter = packageManager === 'bun' ? 'bun' : 'node'
  const adapterId = options.adapter || (skipPrompts ? defaultAdapter : await p.select({
    message: 'Which adapter do you want to use?',
    options: Object.values(ADAPTER_REGISTRY).map((adapter) => ({ value: adapter.id, label: adapter.label })),
    initialValue: defaultAdapter
  }))
  if (p.isCancel(adapterId)) return p.cancel('Cancelled.')

  const selectedPlugins = options.plugins !== undefined ? parseIds(options.plugins) : skipPrompts ? DEFAULTS.plugins : await p.groupMultiselect({
    message: 'Which plugins do you want to start with? (space to select, enter to confirm)',
    options: Object.fromEntries(pluginCatalog.byCategory().map(([category, specs]) => [
      CATEGORY_LABELS[category],
      specs.map((spec) => ({ value: spec.id, label: spec.id, hint: spec.description }))
    ])),
    initialValues: DEFAULTS.plugins,
    required: false
  })
  if (p.isCancel(selectedPlugins)) return p.cancel('Cancelled.')
  const unknownPlugins = selectedPlugins.filter((id) => !pluginCatalog.get(id))
  if (unknownPlugins.length > 0) {
    return fail(`Unknown plugin${unknownPlugins.length > 1 ? 's' : ''}: ${unknownPlugins.join(', ')}. Available: ${pluginCatalog.ids.join(', ')}`)
  }
  // Deselecting everything (or `--plugins ''`) falls back to the defaults
  // rather than scaffolding a project with no routing story at all.
  const requestedIds = selectedPlugins.length > 0 ? selectedPlugins : DEFAULTS.plugins
  const adapter = ADAPTER_REGISTRY[adapterId]!
  const draft = new ProjectPlan({ adapter, pluginIds: requestedIds })
  const pluginIds = draft.plugins.map((spec) => spec.id)
  const usableExampleIds = draft.examples.map((example) => example.id)

  const selectedRoutes = options.routes !== undefined
    ? parseIds(options.routes)
    : options.examples === false
      ? []
      : skipPrompts ? usableExampleIds : await p.multiselect({
        message: 'Which example routes do you want to scaffold? (space to select, enter to confirm)',
        options: draft.examples.map((example) => ({ value: example.id, label: `${example.method} ${example.urlPath}`, hint: example.summary })),
        initialValues: usableExampleIds,
        required: false
      })
  if (p.isCancel(selectedRoutes)) return p.cancel('Cancelled.')
  const templateIds = selectedRoutes.includes('none') ? [] : selectedRoutes
  const unknownRoutes = templateIds.filter((id) => !usableExampleIds.includes(id))
  if (unknownRoutes.length > 0) {
    return fail(`Unknown route template${unknownRoutes.length > 1 ? 's' : ''}: ${unknownRoutes.join(', ')}. Available: ${usableExampleIds.join(', ')}`)
  }

  const install = options.install ?? (skipPrompts ? DEFAULTS.install : await p.confirm({ message: 'Install dependencies now?', initialValue: DEFAULTS.install }))
  if (p.isCancel(install)) return p.cancel('Cancelled.')

  if (install && (adapterId === 'bun' || packageManager === 'bun') && !isBunAvailable()) {
    return fail('This project needs Bun, which is not on the PATH. Install it (https://bun.sh), or create a Node project with --adapter node --use-npm. No file was written.')
  }

  const git = options.git ?? (skipPrompts ? DEFAULTS.git : await p.confirm({ message: 'Initialize a git repository?', initialValue: DEFAULTS.git }))
  if (p.isCancel(git)) return p.cancel('Cancelled.')

  if (explainDefaults) {
    const lines: string[] = []
    if (options.adapter === undefined) lines.push(`  --adapter <id>   ${adapterId}  (available: ${ADAPTER_IDS.join(', ')})`)
    if (options.plugins === undefined) lines.push(`  --plugins <ids>  ${pluginIds.join(',')}  (available: ${pluginCatalog.ids.join(', ')})`)
    if (options.routes === undefined && options.examples === undefined) lines.push(`  --routes <ids>   ${templateIds.length > 0 ? templateIds.join(',') : 'none'}  (or --no-examples)`)
    if (options.install === undefined) lines.push(`  --no-install     skip installing dependencies  (default: ${install ? 'installs' : 'skips'})`)
    if (options.git === undefined) lines.push(`  --no-git         skip git init  (default: ${git ? 'inits' : 'skips'})`)
    if (lines.length > 0) p.note(lines.join('\n'), 'Using defaults for unprovided options')
  }

  const plan = new ProjectPlan({ adapter, pluginIds: requestedIds, examples: templateIds })
  for (const note of plan.notes()) p.log.info(note)

  const spinner = p.spinner()
  spinner.start('Scaffolding project')

  await copyTemplate('tsconfig.json', join(targetDir, 'tsconfig.json'))
  await copyTemplate('tsdown.config.ts', join(targetDir, 'tsdown.config.ts'))
  await writeGitignore(join(targetDir, '.gitignore'), plan.usesFs ? FS_GENERATED : [])
  await new ProjectWriter(targetDir).writeAll(await new ProjectGenerator().files(name, plan, packageManager))

  spinner.stop('Project scaffolded')

  // Generates the manifest already at init: the project typechecks/runs before the first `dev`.
  if (plan.usesFs && existsSync(join(targetDir, 'src/routes'))) {
    p.log.step('Generating the route manifest (asterflow generate -> src/routes.gen.ts)')
    await runGenerate({ directory: join(targetDir, 'src/routes'), out: join(targetDir, 'src/routes.gen.ts') })
  }

  const command = installCommand(packageManager)
  let installFailed = false
  if (install) {
    const installSpinner = p.spinner()
    installSpinner.start(`Installing dependencies (${command})`)
    try {
      await execAsync(command, { cwd: targetDir })
      installSpinner.stop('Dependencies installed')
    } catch (error) {
      installFailed = true
      process.exitCode = 1
      installSpinner.stop('Failed to install dependencies')
      p.log.error(error instanceof Error ? error.message : String(error))
    }
  }

  if (git && tryGitInit(targetDir)) p.log.success('Initialized a git repository.')

  for (const spec of plan.plugins) {
    p.log.info(`${spec.packageName}: ${[spec.usageNote, ...spec.notes].join(' ')}`)
  }
  if (plan.usesFs) p.log.step('Route manifest: re-run `asterflow generate` after adding routes (it also runs before `dev`/`build` via predev/prebuild).')
  if (plan.envVars.length > 0) p.log.step('Secrets: .env was generated with random dev values (git-ignored); .env.example documents them.')

  p.note([`cd ${targetDir}`, ...install && !installFailed ? [] : [command], scriptCommand(packageManager, 'dev')].join('\n'), 'Next steps')
  p.outro(installFailed
    ? `Created ${name} at ${targetDir}, but its dependencies are not installed: run \`${command}\` there.`
    : `Success! Created ${name} at ${targetDir}`)
}
