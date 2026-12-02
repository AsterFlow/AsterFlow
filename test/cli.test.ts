import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { runAdd } from '../packages/cli/src/commands/add'
import { runGenerate } from '../packages/cli/src/commands/generate'
import { runInit } from '../packages/cli/src/commands/init'
import { runList } from '../packages/cli/src/commands/list'
import { PackageGenerator } from '../packages/cli/src/generators/packageJson'
import { ProjectPlan } from '../packages/cli/src/generators/ProjectPlan'
import { copyTemplate, isGitignored, writeGitignore } from '../packages/cli/src/helpers/copyTemplate'
import { tryGitInit } from '../packages/cli/src/helpers/git'
import { isFolderEmpty } from '../packages/cli/src/helpers/isFolderEmpty'
import { isWriteable } from '../packages/cli/src/helpers/isWriteable'
import { CLI_VERSION, otherMajor, resolveAsterflowVersion, resolveLatestVersion } from '../packages/cli/src/helpers/npmVersion'
import { projectNameFrom, validateProjectName } from '../packages/cli/src/helpers/validateProjectName'
import { ADAPTER_REGISTRY } from '../packages/cli/src/registry/adapters'
import { detectPackageManager, installCommand, resolvePackageManager, scriptCommand } from '../packages/cli/src/utils/packageManager'

/** Range every AsterFlow package gets when its line has no stable release: the version of this CLI. */
const OWN_RANGE = `^${CLI_VERSION}`
const LINE = CLI_VERSION.split('.').slice(0, 2).join('.')
const dirs: string[] = []
const originalFetch = globalThis.fetch

const PackageManifest = z.object({
  name: z.string().optional(),
  dependencies: z.record(z.string()).default({}),
  devDependencies: z.record(z.string()).default({}),
  scripts: z.record(z.string()).default({}),
  engines: z.record(z.string()).optional()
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
      // `latest` is the previous major: what a prerelease user must never get.
      : { 'dist-tags': { latest: '1.9.9' }, versions: { '1.9.9': {}, [CLI_VERSION]: {} } }
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
  }, { preconnect: async () => {} })
}

describe('helpers', () => {
  test('validateProjectName', () => {
    expect(validateProjectName('asterflow-app')).toEqual({ valid: true })
    expect(validateProjectName('UPPER')).toEqual({ valid: false, problems: expect.any(Array) })
  })

  test('projectNameFrom turns any folder name into a valid npm name', () => {
    expect(projectNameFrom('my-api')).toBe('my-api')
    expect(projectNameFrom('My App')).toBe('my-app')
    expect(projectNameFrom('.Olá Café_')).toBe('ola-cafe')
    expect(projectNameFrom('日本')).toBe('my-asterflow-app')
    expect(projectNameFrom('')).toBe('my-asterflow-app')
    for (const folder of ['My App', '@scope/x', '...', 'node_modules', 'a'.repeat(300)]) expect(validateProjectName(projectNameFrom(folder))).toEqual({ valid: true })
  })

  test('writeGitignore creates the file, and only appends the missing rules to an existing one', async () => {
    const file = join(await tempDir(), '.gitignore')
    await writeGitignore(file, ['src/routes.gen.ts'])
    expect(await readFile(file, 'utf-8')).toBe('node_modules\ndist\n.env\nsrc/routes.gen.ts\n')

    await writeFile(file, 'secret.key\n/dist/\n.env*\n!.env.example')
    await writeGitignore(file, [])
    expect(await readFile(file, 'utf-8')).toBe('secret.key\n/dist/\n.env*\n!.env.example\nnode_modules\n')
    await writeGitignore(file, [])
    expect(await readFile(file, 'utf-8')).toBe('secret.key\n/dist/\n.env*\n!.env.example\nnode_modules\n')
    expect(isGitignored('.env\n!.env', '.env')).toBe(false)
    expect(isGitignored('# .env\n.envrc', '.env')).toBe(false)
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
    const dest = join(dir, 'tsconfig.json')
    await copyTemplate('tsconfig.json', dest)
    expect(await readFile(dest, 'utf-8')).toContain('"strict": true')
  })

  test('packageManager detection and commands', async () => {
    const dir = await tempDir()
    const { PATH, npm_config_user_agent: agent } = process.env
    try {
      delete process.env.npm_config_user_agent
      process.env.PATH = dir
      expect(detectPackageManager(dir)).toBe('npm')
      await writeFile(join(dir, 'bun'), '')
      expect(detectPackageManager(dir)).toBe('bun')
      for (const manager of ['npm', 'pnpm', 'yarn', 'bun'] as const) {
        process.env.npm_config_user_agent = `${manager}/10.9.0 npm/? node/v22.12.0 linux x64`
        expect(detectPackageManager(dir)).toBe(manager)
      }
    } finally {
      process.env.PATH = PATH
      if (agent === undefined) delete process.env.npm_config_user_agent
      else process.env.npm_config_user_agent = agent
    }
    await writeFile(join(dir, 'pnpm-lock.yaml'), '')
    expect(detectPackageManager(dir)).toBe('pnpm')
    expect(resolvePackageManager('npm', dir)).toBe('npm')
    expect(installCommand('yarn')).toBe('yarn')
    expect(installCommand('bun')).toBe('bun install')
    expect(scriptCommand('yarn', 'dev')).toBe('yarn dev')
    expect(scriptCommand('npm', 'dev')).toBe('npm run dev')
  })

  test('otherMajor compares a range with the version of this CLI', () => {
    const major = Number(CLI_VERSION.split('.')[0])
    for (const range of ['^2.2.0', '2', '~2.1', '=v2.0.0-beta.1', '2.x', '^1.0.0 || ^2.0.0']) expect(otherMajor(range)).toBe(Number(/\d/.exec(range)![0]))
    for (const range of [`^${CLI_VERSION}`, `^2.0.0 || ^${major}.0.0`, 'latest', 'next', 'workspace:*', '*', '>=2', 'file:../2', 'github:a/b']) expect(otherMajor(range)).toBeUndefined()
  })

  test('npm versions use the registry and fall back', async () => {
    mockFetch()
    expect(await resolveAsterflowVersion('asterflow')).toBe(OWN_RANGE)
    expect(await resolveLatestVersion('tsdown', '0.23.0')).toBe('^0.23.5')

    // Once the line is stable, its newest patch wins over the prerelease.
    globalThis.fetch = Object.assign(async () => Response.json({ versions: { [`${LINE}.1`]: {}, [`${LINE}.7`]: {}, '1.9.9': {}, '99.0.0': {} } }), { preconnect: async () => {} })
    expect(await resolveAsterflowVersion('asterflow')).toBe(`^${LINE}.7`)

    globalThis.fetch = Object.assign(async () => new Response(null, { status: 500 }), { preconnect: async () => {} })
    expect(await resolveLatestVersion('tsdown', '0.23.0')).toBe('^0.23.0')
    expect(await resolveAsterflowVersion('asterflow')).toBe(OWN_RANGE)

    globalThis.fetch = Object.assign(async () => { throw new Error('offline') }, { preconnect: async () => {} })
    expect(await resolveLatestVersion('tsdown', '0.23.0')).toBe('^0.23.0')
  })

  test('tryGitInit returns a boolean for a temp directory and false inside a repository', async () => {
    const dir = await tempDir()
    expect(typeof tryGitInit(dir)).toBe('boolean')
    execFileSync('git', ['init', '-q', dir])
    const nested = join(dir, 'nested')
    await mkdir(nested)
    expect(tryGitInit(nested)).toBe(false)
  })
})

describe('generators', () => {
  const manifest = async (adapter: string, pluginIds: string[]) => {
    mockFetch()
    const plan = new ProjectPlan({ adapter: ADAPTER_REGISTRY[adapter]!, pluginIds })
    return PackageManifest.parse(JSON.parse(await new PackageGenerator().render('demo', plan)))
  }

  test('package.json has the fs-specific dependencies and scripts', async () => {
    const pkg = await manifest('bun', ['fs', 'multipart'])
    expect(pkg.dependencies['@asterflow/fs']).toBe(OWN_RANGE)
    expect(pkg.dependencies['@asterflow/router']).toBe(OWN_RANGE)
    expect(pkg.devDependencies['@asterflow/cli']).toBe(OWN_RANGE)
    expect(pkg.scripts.predev).toBe('asterflow generate')
    expect(pkg.engines).toBeUndefined()
  })

  test('package.json declares what each adapter imports, types included', async () => {
    const express = await manifest('express', ['cors'])
    expect(express.dependencies.express).toBe('^5.1.0')
    expect(express.devDependencies['@types/express']).toBe('^5.0.6')
    const fastify = await manifest('fastify', ['cors'])
    expect(fastify.dependencies.fastify).toBe('^5.12.1')
    expect(fastify.devDependencies['@types/express']).toBeUndefined()
    expect((await manifest('node', ['cors'])).dependencies).not.toHaveProperty('express')
  })

  test('the Node start script uses no flag that Node 20 rejects', async () => {
    for (const adapter of ['node', 'express', 'fastify']) {
      const pkg = await manifest(adapter, ['jwt'])
      expect(pkg.scripts.start).toBe('node dist/index.mjs')
      expect(pkg.engines).toEqual({ node: '>=20.12.0' })
      expect(pkg.scripts.dev).toBe('tsx watch src/index.ts')
      expect(pkg.devDependencies.tsx).toBeString()
    }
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

    await runAdd({ names: 'fs', directory: dir, install: false })
    const pkg = PackageManifest.parse(JSON.parse(await readFile(join(dir, 'package.json'), 'utf-8')))
    expect(pkg.dependencies['@asterflow/fs']).toBe(OWN_RANGE)

    await runAdd({ names: '', directory: dir })
    expect(process.exitCode).toBe(1)
    await runAdd({ names: 'nope', directory: dir })
    expect(process.exitCode).toBe(1)
    expect(error).toHaveBeenCalled()
    void log
    process.exitCode = 0
  })

  test('add fs prints and writes everything a file route needs', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts: { prebuild: 'rm -rf dist' }, dependencies: { asterflow: OWN_RANGE } }))
    await writeFile(join(dir, '.gitignore'), 'dist\n')
    mockFetch()
    const lines: string[] = []
    const keep = (line: string): void => { lines.push(line) }
    const spies = [spyOn(console, 'log').mockImplementation(keep), spyOn(console, 'warn').mockImplementation(keep)]

    await runAdd({ names: 'fs', directory: dir, dryRun: true })
    expect(await readFile(join(dir, '.gitignore'), 'utf-8')).toBe('dist\n')
    expect(lines.join('\n')).toContain('would list in .gitignore: src/routes.gen.ts')

    await runAdd({ names: 'fs', directory: dir, install: false })
    await runAdd({ names: 'fs', directory: dir, install: false })
    for (const spy of spies) spy.mockRestore()
    expect(lines.join('\n')).toContain('import \'./routes.gen\'')
    expect(lines.join('\n')).toContain('The `prebuild` script exists: add `asterflow generate` to it')
    const pkg = PackageManifest.parse(JSON.parse(await readFile(join(dir, 'package.json'), 'utf-8')))
    expect(pkg.scripts).toEqual({ prebuild: 'rm -rf dist', predev: 'asterflow generate' })
    // routes.gen.ts imports the router and the reference entry imports the adapter.
    expect(pkg.dependencies).toEqual({ '@asterflow/adapter': OWN_RANGE, '@asterflow/fs': OWN_RANGE, '@asterflow/router': OWN_RANGE, asterflow: OWN_RANGE })
    expect(pkg.devDependencies).toEqual({ '@asterflow/cli': OWN_RANGE })
    expect(await readFile(join(dir, '.gitignore'), 'utf-8')).toBe('dist\nsrc/routes.gen.ts\nsrc/routes.types.gen.ts\n')
  })

  test.each([
    ['another major version of asterflow', '{"dependencies":{"asterflow":"^2.2.0"}}', 'npx @asterflow/cli@2 add cors'],
    ['a package.json that is not JSON', '{bad', 'package.json is not valid JSON']
  ])('add writes nothing for %s', async (_name, manifest, message) => {
    const dir = await tempDir()
    await writeFile(join(dir, 'package.json'), manifest)
    mockFetch()
    const lines: string[] = []
    const keep = (line: string): void => { lines.push(line) }
    const spies = [spyOn(console, 'log').mockImplementation(keep), spyOn(console, 'error').mockImplementation(keep)]
    await runAdd({ names: 'cors', directory: dir })
    for (const spy of spies) spy.mockRestore()
    expect(process.exitCode).toBe(1)
    process.exitCode = 0
    expect(lines.join('\n')).toContain(message)
    expect(await readdir(dir)).toEqual(['package.json'])
    expect(await readFile(join(dir, 'package.json'), 'utf-8')).toBe(manifest)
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
    expect(pkg.dependencies['@asterflow/fs']).toBe(OWN_RANGE)
    expect(pkg.scripts.predev).toBe('asterflow generate')
    expect(await readFile(join(target, 'src/index.ts'), 'utf-8')).toContain('import \'./routes.gen\'')
    expect(await readFile(join(target, 'src/routes/index.ts'), 'utf-8')).toContain('Method')
  })

  test('keeps the rules of an existing .gitignore and derives a valid name from the folder', async () => {
    const target = join(await tempDir(), 'My App')
    await mkdir(target)
    await writeFile(join(target, '.gitignore'), 'secret.key\nmy-stuff\n')
    mockFetch()
    await runInit({ directory: target, plugins: 'fs', install: false, git: false, yes: true })
    expect(await readFile(join(target, '.gitignore'), 'utf-8')).toBe('secret.key\nmy-stuff\nnode_modules\ndist\n.env\nsrc/routes.gen.ts\nsrc/routes.types.gen.ts\n')
    expect(JSON.parse(await readFile(join(target, 'package.json'), 'utf-8')).name).toBe('my-app')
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
