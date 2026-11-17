import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { runAdd } from '../packages/cli/src/commands/add'
import { runGenerate } from '../packages/cli/src/commands/generate'
import { runInit } from '../packages/cli/src/commands/init'
import { runList } from '../packages/cli/src/commands/list'
import { generateEntry } from '../packages/cli/src/generators/appEntry'
import { generatePackage } from '../packages/cli/src/generators/packageJson'
import { generateRoutes } from '../packages/cli/src/generators/routes'
import { copyTemplate, readTemplate } from '../packages/cli/src/helpers/copyTemplate'
import { tryGitInit } from '../packages/cli/src/helpers/git'
import { isFolderEmpty } from '../packages/cli/src/helpers/isFolderEmpty'
import { isWriteable } from '../packages/cli/src/helpers/isWriteable'
import { resolveAsterflowVersion, resolveLatestVersion } from '../packages/cli/src/helpers/npmVersion'
import { validateProjectName } from '../packages/cli/src/helpers/validateProjectName'
import { ADAPTER_REGISTRY } from '../packages/cli/src/registry/adapters'
import { PLUGIN_REGISTRY } from '../packages/cli/src/registry/plugins'
import { availableTemplates, templateTarget } from '../packages/cli/src/registry/templates'
import { addCommand, detectPackageManager, installCommand, resolvePackageManager } from '../packages/cli/src/utils/packageManager'

const dirs: string[] = []
const originalFetch = globalThis.fetch

const PackageManifest = z.object({
  name: z.string().optional(),
  dependencies: z.record(z.string()).default({}),
  devDependencies: z.record(z.string()).default({}),
  scripts: z.record(z.string()).default({})
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'asterflow-cli-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  globalThis.fetch = originalFetch
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function mockFetch(): void {
  globalThis.fetch = Object.assign(async (input: string | URL | Request) => {
    const url = String(input)
    const body = url.includes('tsdown')
      ? { 'dist-tags': { latest: '0.23.5' } }
      : { versions: { '2.2.0': {}, '3.0.0': {} } }
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
  }, { preconnect: async () => {} })
}

describe('helpers', () => {
  test('validateProjectName', () => {
    expect(validateProjectName('asterflow-app')).toEqual({ valid: true })
    expect(validateProjectName('UPPER')).toEqual({ valid: false, problems: expect.any(Array) })
  })

  test('isFolderEmpty handles allowed and conflicting entries', async () => {
    const dir = await tempDir()
    expect(isFolderEmpty(dir, 'app')).toBe(true)
    await writeFile(join(dir, '.gitignore'), '')
    expect(isFolderEmpty(dir, 'app')).toBe(true)
    await writeFile(join(dir, 'index.ts'), '')
    const log = spyOn(console, 'log').mockImplementation(() => {})
    expect(isFolderEmpty(dir, 'app')).toBe(false)
    expect(log).toHaveBeenCalled()
  })

  test('isWriteable checks the directory', async () => {
    expect(await isWriteable(await tempDir())).toBe(true)
    expect(await isWriteable('/definitely/not/a/real/path')).toBe(false)
  })

  test('copyTemplate reads and writes templates', async () => {
    const dir = await tempDir()
    const dest = join(dir, 'index.ts')
    await copyTemplate('routes/index.ts', dest)
    expect(await readFile(dest, 'utf-8')).toContain('Method')
    expect(await readTemplate('routes/index.ts')).toContain('Method')
  })

  test('packageManager detection and commands', async () => {
    const dir = await tempDir()
    expect(detectPackageManager(dir)).toBe('bun')
    await writeFile(join(dir, 'pnpm-lock.yaml'), '')
    expect(detectPackageManager(dir)).toBe('pnpm')
    expect(resolvePackageManager('npm', dir)).toBe('npm')
    expect(installCommand('yarn')).toBe('yarn')
    expect(installCommand('bun')).toBe('bun install')
    expect(addCommand('bun', ['a'])).toBe('bun add a')
    expect(addCommand('pnpm', ['a'])).toBe('pnpm add a')
    expect(addCommand('yarn', ['a'])).toBe('yarn add a')
    expect(addCommand('npm', ['a'])).toBe('npm install a')
  })

  test('npm versions use the registry and fall back', async () => {
    mockFetch()
    expect(await resolveAsterflowVersion('asterflow')).toBe('^2.2.0')
    expect(await resolveLatestVersion('tsdown', '0.23.0')).toBe('^0.23.5')

    globalThis.fetch = Object.assign(async () => new Response(null, { status: 500 }), { preconnect: async () => {} })
    expect(await resolveLatestVersion('tsdown', '0.23.0')).toBe('^0.23.0')
    expect(await resolveAsterflowVersion('asterflow')).toBe('^2.2.0')

    globalThis.fetch = Object.assign(async () => { throw new Error('offline') }, { preconnect: async () => {} })
    expect(await resolveLatestVersion('tsdown', '0.23.0')).toBe('^0.23.0')
  })

  test('tryGitInit returns a boolean for a temp directory', async () => {
    const dir = await tempDir()
    expect(typeof tryGitInit(dir)).toBe('boolean')
    expect(tryGitInit(process.cwd())).toBe(false)
  })
})

describe('generators', () => {
  test('generateEntry with and without fs', () => {
    const adapter = ADAPTER_REGISTRY.bun!
    const withFs = generateEntry({ adapter, plugins: [PLUGIN_REGISTRY.fs!], stub: true })
    expect(withFs).toContain('import \'./routes.gen\'')
    expect(withFs).not.toContain('Method.type')

    const withoutFs = generateEntry({ adapter, plugins: [], stub: true })
    expect(withoutFs).toContain('Method.type(Method.GET)')
    expect(withoutFs).toContain('listen')

    const noStub = generateEntry({ adapter, plugins: [], stub: false })
    expect(noStub).not.toContain('Method.type')
  })

  test('generateRoutes selects templates only with fs', async () => {
    expect(await generateRoutes({ pluginIds: [], templateIds: ['hello'] })).toEqual([])
    const routes = await generateRoutes({ pluginIds: ['fs', 'multipart'], templateIds: ['hello', 'upload'] })
    expect(routes.map((route) => route.fileName)).toEqual(['index.ts', 'upload/index.ts'])
    expect(routes[0]!.content).toContain('Method')
  })

  test('template registry helpers', () => {
    expect(templateTarget({ path: '/', source: '', id: '', summary: '' })).toBe('index.ts')
    expect(templateTarget({ path: '/users', source: '', id: '', summary: '' })).toBe('users/index.ts')
    expect(availableTemplates(['fs']).map((template) => template.id)).toEqual(['hello'])
    expect(availableTemplates(['fs', 'multipart']).map((template) => template.id)).toEqual(['hello', 'upload'])
  })

  test('generatePackage includes fs-specific dependencies', async () => {
    mockFetch()
    const pkg = PackageManifest.parse(JSON.parse(await generatePackage({
      name: 'demo',
      adapter: ADAPTER_REGISTRY.bun!,
      plugins: [PLUGIN_REGISTRY.fs!, PLUGIN_REGISTRY.multipart!]
    })))

    expect(pkg.dependencies['@asterflow/fs']).toBe('^2.2.0')
    expect(pkg.dependencies['@asterflow/router']).toBe('^2.2.0')
    expect(pkg.devDependencies['@asterflow/cli']).toBe('^2.2.0')
    expect(pkg.scripts.predev).toBe('asterflow generate')
  })
})

describe('commands', () => {
  test('add updates package.json and reports errors', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({ dependencies: {} }))
    await writeFile(join(dir, 'yarn.lock'), '')
    mockFetch()

    const error = spyOn(console, 'error').mockImplementation(() => {})
    const log = spyOn(console, 'log').mockImplementation(() => {})

    await runAdd({ names: 'fs', directory: dir })
    const pkg = PackageManifest.parse(JSON.parse(await readFile(join(dir, 'package.json'), 'utf-8')))
    expect(pkg.dependencies['@asterflow/fs']).toBe('^2.2.0')

    await runAdd({ names: '', directory: dir })
    expect(process.exitCode).toBe(1)
    await runAdd({ names: 'nope', directory: dir })
    expect(process.exitCode).toBe(1)
    expect(error).toHaveBeenCalled()
    void log
    process.exitCode = 0
  })

  test('list prints the plugin registry', () => {
    const log = spyOn(console, 'log').mockImplementation(() => {})
    runList()
    expect(log).toHaveBeenCalled()
  })

  test('generate writes a route manifest', async () => {
    const dir = await tempDir()
    const routes = join(dir, 'routes')
    await mkdir(routes, { recursive: true })
    await writeFile(join(routes, 'index.ts'), 'export default {}')
    const out = join(dir, 'routes.gen.ts')

    await runGenerate({ directory: routes, out, watch: false })
    expect(await readFile(out, 'utf-8')).toContain('globalThis.__ASTERFLOW_ROUTES__')
  })
})


describe('init command', () => {
  test('scaffolds a project without install or git', async () => {
    const dir = await tempDir()
    const target = join(dir, 'app')
    mockFetch()

    await runInit({
      directory: target,
      name: 'demo-app',
      adapter: 'bun',
      plugins: 'fs',
      routes: 'hello',
      install: false,
      git: false,
      yes: true,
      packageManager: 'bun'
    })

    const pkg = PackageManifest.parse(JSON.parse(await readFile(join(target, 'package.json'), 'utf-8')))
    expect(pkg.name).toBe('demo-app')
    expect(pkg.dependencies['@asterflow/fs']).toBe('^2.2.0')
    expect(pkg.scripts.predev).toBe('asterflow generate')
    expect(await readFile(join(target, 'src/index.ts'), 'utf-8')).toContain('import \'./routes.gen\'')
    expect(await readFile(join(target, 'src/routes/index.ts'), 'utf-8')).toContain('Method')
  })

  test('rejects invalid names and adapters', async () => {
    const dir = await tempDir()
    const target = join(dir, 'app')
    await runInit({ directory: target, name: 'INVALID', adapter: 'bun', yes: true, install: false, git: false })
    expect(process.exitCode).toBe(1)

    process.exitCode = 0
    await runInit({ directory: target, name: 'demo-app', adapter: 'nope', yes: true, install: false, git: false })
    expect(process.exitCode).toBe(1)
    process.exitCode = 0
  })
})
