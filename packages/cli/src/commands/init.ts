import * as p from '@clack/prompts'
import isCI from 'ci-info'
import { exec } from 'child_process'
import { appendFile, mkdir, writeFile } from 'fs/promises'
import { basename, dirname, join, resolve } from 'path'
import { promisify } from 'util'
import { generateEntry } from '../generators/appEntry'
import { generatePackage } from '../generators/packageJson'
import { generateRoutes } from '../generators/routes'
import { copyTemplate } from '../helpers/copyTemplate'
import { tryGitInit } from '../helpers/git'
import { isFolderEmpty } from '../helpers/isFolderEmpty'
import { isWriteable } from '../helpers/isWriteable'
import { validateProjectName } from '../helpers/validateProjectName'
import { ADAPTER_IDS, ADAPTER_REGISTRY } from '../registry/adapters'
import { PLUGIN_REGISTRY } from '../registry/plugins'
import { availableTemplates, TEMPLATE_IDS } from '../registry/templates'
import type { PackageManager } from '../utils/packageManager'
import { installCommand, resolvePackageManager } from '../utils/packageManager'

const execAsync = promisify(exec)

export interface InitOptions {
  directory?: string
  name?: string
  adapter?: string
  /** Comma-separated plugin ids, e.g. "fs,multipart" - same style as `asterflow add`. */
  plugins?: string
  /** Comma-separated route template ids, e.g. "hello,upload", or "none" - same style as `plugins`. */
  routes?: string
  install?: boolean
  git?: boolean
  packageManager?: PackageManager
  /** Accept defaults for anything not explicitly set, without prompting - even with zero other flags. */
  yes?: boolean
}

const DEFAULTS = {
  adapter: 'bun',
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
  p.intro('Create a new AsterFlow project')

  const targetDir = resolve(options.directory ?? '.')
  const defaultName = basename(targetDir) === '.' ? 'my-asterflow-app' : basename(targetDir)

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

  const adapterId = options.adapter || (skipPrompts ? DEFAULTS.adapter : await p.select({
    message: 'Which adapter do you want to use?',
    options: Object.values(ADAPTER_REGISTRY).map((adapter) => ({ value: adapter.id, label: adapter.label })),
    initialValue: DEFAULTS.adapter
  }))
  if (p.isCancel(adapterId)) return p.cancel('Cancelled.')

  const selectedPlugins = options.plugins !== undefined ? parseIds(options.plugins) : skipPrompts ? DEFAULTS.plugins : await p.multiselect({
    message: 'Which plugins do you want to install? (space to select, enter to confirm)',
    options: Object.values(PLUGIN_REGISTRY).map((plugin) => ({ value: plugin.id, label: plugin.packageName, hint: plugin.description })),
    initialValues: DEFAULTS.plugins,
    required: false
  })
  if (p.isCancel(selectedPlugins)) return p.cancel('Cancelled.')
  const unknownPlugins = selectedPlugins.filter((id) => !PLUGIN_REGISTRY[id])
  if (unknownPlugins.length > 0) {
    return fail(`Unknown plugin${unknownPlugins.length > 1 ? 's' : ''}: ${unknownPlugins.join(', ')}. Available: ${Object.keys(PLUGIN_REGISTRY).join(', ')}`)
  }
  // Deselecting everything (or `--plugins ''`) falls back to the defaults
  // rather than scaffolding a project with no routing story at all.
  const pluginIds = selectedPlugins.length > 0 ? selectedPlugins : DEFAULTS.plugins

  const usableTemplates = availableTemplates(pluginIds)
  const usableTemplateIds = usableTemplates.map((template) => template.id)

  const selectedRoutes = options.routes !== undefined ? parseIds(options.routes) : skipPrompts ? usableTemplateIds : await p.multiselect({
    message: 'Which example routes do you want to scaffold? (space to select, enter to confirm)',
    options: usableTemplates.map((template) => ({ value: template.id, label: template.path, hint: template.summary })),
    initialValues: usableTemplateIds,
    required: false
  })
  if (p.isCancel(selectedRoutes)) return p.cancel('Cancelled.')
  const templateIds = selectedRoutes.includes('none') ? [] : selectedRoutes
  const unknownRoutes = templateIds.filter((id) => !usableTemplateIds.includes(id))
  if (unknownRoutes.length > 0) {
    return fail(`Unknown route template${unknownRoutes.length > 1 ? 's' : ''}: ${unknownRoutes.join(', ')}. Available: ${usableTemplateIds.join(', ')}`)
  }

  const install = options.install ?? (skipPrompts ? DEFAULTS.install : await p.confirm({ message: 'Install dependencies now?', initialValue: DEFAULTS.install }))
  if (p.isCancel(install)) return p.cancel('Cancelled.')

  const git = options.git ?? (skipPrompts ? DEFAULTS.git : await p.confirm({ message: 'Initialize a git repository?', initialValue: DEFAULTS.git }))
  if (p.isCancel(git)) return p.cancel('Cancelled.')

  if (explainDefaults) {
    const lines: string[] = []
    if (options.adapter === undefined) lines.push(`  --adapter <id>   ${adapterId}  (available: ${ADAPTER_IDS.join(', ')})`)
    if (options.plugins === undefined) lines.push(`  --plugins <ids>  ${pluginIds.join(',')}  (available: ${Object.keys(PLUGIN_REGISTRY).join(', ')})`)
    if (options.routes === undefined) lines.push(`  --routes <ids>   ${templateIds.length > 0 ? templateIds.join(',') : 'none'}  (available: ${TEMPLATE_IDS.join(', ')})`)
    if (options.install === undefined) lines.push(`  --no-install     skip installing dependencies  (default: ${install ? 'installs' : 'skips'})`)
    if (options.git === undefined) lines.push(`  --no-git         skip git init  (default: ${git ? 'inits' : 'skips'})`)
    if (lines.length > 0) p.note(lines.join('\n'), 'Using defaults for unprovided options')
  }

  const adapter = ADAPTER_REGISTRY[adapterId]!
  const plugins = pluginIds.map((id) => PLUGIN_REGISTRY[id]!)

  const spinner = p.spinner()
  spinner.start('Scaffolding project')

  const srcDir = join(targetDir, 'src')
  await mkdir(srcDir, { recursive: true })

  await writeFile(join(targetDir, 'package.json'), await generatePackage({ name, adapter, plugins }))
  await copyTemplate('tsconfig.json', join(targetDir, 'tsconfig.json'))
  await copyTemplate('tsdown.config.ts', join(targetDir, 'tsdown.config.ts'))
  await writeFile(join(srcDir, 'index.ts'), generateEntry({ adapter, plugins, stub: templateIds.length > 0 }))

  await copyTemplate('gitignore', join(targetDir, '.gitignore'))
  if (plugins.some((plugin) => plugin.id === 'fs')) await appendFile(join(targetDir, '.gitignore'), 'src/routes.gen.ts\n')

  for (const file of await generateRoutes({ pluginIds, templateIds })) {
    const filePath = join(srcDir, 'routes', file.fileName)
    await mkdir(dirname(filePath), { recursive: true })
    await writeFile(filePath, file.content)
  }

  spinner.stop('Project scaffolded')

  const packageManager = resolvePackageManager(options.packageManager, targetDir)

  if (install) {
    const command = installCommand(packageManager)
    const installSpinner = p.spinner()
    installSpinner.start(`Installing dependencies (${command})`)
    try {
      await execAsync(command, { cwd: targetDir })
      installSpinner.stop('Dependencies installed')
    } catch (error) {
      installSpinner.stop('Failed to install dependencies')
      p.log.error(error instanceof Error ? error.message : String(error))
    }
  }

  if (git && tryGitInit(targetDir)) p.log.success('Initialized a git repository.')

  for (const plugin of plugins) {
    p.log.info(`${plugin.packageName}: ${plugin.usageNote}`)
  }

  const runDev = `${packageManager} ${packageManager === 'yarn' ? '' : 'run '}dev`
  p.note(`cd ${targetDir}\n${runDev}`, 'Next steps')
  p.outro(`Success! Created ${name} at ${targetDir}`)
}
