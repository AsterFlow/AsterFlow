import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runAdd } from '../../../packages/cli/src/commands/add'
import { runInit } from '../../../packages/cli/src/commands/init'

const CLI = join(import.meta.dir, '../../../packages/cli/src/index.ts')

/*
 * What `init` and `add` ask the package manager to do, with a fake executable on
 * the PATH that records its arguments and the package.json it was given.
 */

const originalPath = process.env.PATH
const originalFetch = globalThis.fetch
let root = ''
let output: string[] = []
let restore: () => void = () => {}

/** Fake package managers: they append `<name> <args>` to `calls.txt` and exit with `exitCode`. */
async function fakeManagers(exitCode: number): Promise<void> {
  const bin = join(root, 'bin')
  await mkdir(bin, { recursive: true })
  for (const name of ['bun', 'npm', 'pnpm', 'yarn']) {
    await writeFile(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${root}/calls.txt"\nexit ${exitCode}\n`)
    await chmod(join(bin, name), 0o755)
  }
  process.env.PATH = `${bin}:/usr/bin:/bin`
}

const calls = async (): Promise<string[]> => existsSync(join(root, 'calls.txt')) ? (await readFile(join(root, 'calls.txt'), 'utf-8')).trim().split('\n').map((line) => line.trim()) : []

async function project(files: Record<string, string>): Promise<string> {
  const dir = join(root, 'app')
  await mkdir(dir)
  await writeFile(join(dir, 'package.json'), JSON.stringify({ dependencies: {} }))
  for (const [name, content] of Object.entries(files)) await writeFile(join(dir, name), content)
  return dir
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'asterflow-cli-install-'))
  output = []
  globalThis.fetch = Object.assign(async () => new Response(null, { status: 500 }), { preconnect: async () => {} })
  const capture = (...args: unknown[]): true => {
    output.push(args.map(String).join(' '))
    return true
  }
  const spies = [
    spyOn(process.stdout, 'write').mockImplementation(capture as never),
    spyOn(console, 'log').mockImplementation(capture as never),
    spyOn(console, 'error').mockImplementation(capture as never)
  ]
  restore = () => spies.forEach((spy) => spy.mockRestore())
  process.exitCode = 0
})

afterEach(async () => {
  restore()
  process.env.PATH = originalPath
  globalThis.fetch = originalFetch
  process.exitCode = 0
  await rm(root, { recursive: true, force: true })
})

describe('add', () => {
  test.each([
    ['bun', {}, 'bun install'],
    ['npm', { 'package-lock.json': '{}' }, 'npm install'],
    ['pnpm', { 'pnpm-lock.yaml': '' }, 'pnpm install'],
    ['yarn', { 'yarn.lock': '' }, 'yarn']
  ])('%s installs the ranges of package.json, never a bare package name', async (_name, files, command) => {
    await fakeManagers(0)
    const dir = await project(files as Record<string, string>)
    await runAdd({ names: ['multipart', 'cors'], directory: dir })
    expect(await calls()).toEqual([command])
    const { dependencies } = JSON.parse(await readFile(join(dir, 'package.json'), 'utf-8'))
    expect(Object.keys(dependencies)).toEqual(['@asterflow/cors', '@asterflow/multipart', '@asterflow/router'])
    expect(new Set(Object.values(dependencies)).size).toBe(1)
    expect(process.exitCode).toBe(0)
  })

  test('a failed install exits with 1 and prints the command to run', async () => {
    await fakeManagers(1)
    await runAdd({ names: 'cors', directory: await project({}) })
    expect(process.exitCode).toBe(1)
    expect(output.join('\n')).toContain('Install failed - run manually: bun install')
    expect(output.join('\n')).not.toContain('Dependencies installed')
  })

  test('creates .env with random secrets when git ignores it', async () => {
    const dir = await project({ '.gitignore': 'node_modules\n.env\n' })
    await runAdd({ names: 'jwt', directory: dir, install: false })
    expect(await readFile(join(dir, '.env'), 'utf-8')).toMatch(/JWT_SECRET=[0-9a-f]{64}/)
    expect(await readFile(join(dir, '.env.example'), 'utf-8')).toContain('JWT_SECRET=change-me')
  })

  test('never writes secrets to a .env that git would track', async () => {
    const dir = await project({ '.gitignore': 'node_modules\n' })
    await runAdd({ names: 'jwt', directory: dir, install: false })
    expect(existsSync(join(dir, '.env'))).toBe(false)
    expect(output.join('\n')).toContain('No .env was written')
  })
})

describe('init', () => {
  /** Runs the real command line, so the exit code is the one a shell or a CI job sees. */
  async function init(name: string): Promise<{ code: number, text: string }> {
    const proc = Bun.spawn([process.execPath, CLI, 'init', join(root, name), '--plugins', 'cors', '--no-git', '--use-npm', '--yes'], { env: process.env, stdout: 'pipe', stderr: 'pipe' })
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
    return { code: await proc.exited, text: stdout + stderr }
  }

  test('a failed install exits with 1 and says what is left to do', async () => {
    await fakeManagers(1)
    const { code, text } = await init('broken')
    expect(code).toBe(1)
    expect(text).not.toContain('Success!')
    expect(text).toContain('its dependencies are not installed')
    expect(text.lastIndexOf('npm install')).toBeGreaterThan(text.indexOf('Next steps'))
  }, 30_000)

  test('a successful install exits with 0', async () => {
    await fakeManagers(0)
    const { code, text } = await init('fine')
    expect(code).toBe(0)
    expect(await calls()).toEqual(['npm install'])
    expect(text).toContain('Success! Created fine')
  }, 30_000)
})

describe('a machine without Bun', () => {
  /** Runs `init` on a PATH that has npm, but not Bun. */
  async function initWithNpm(name: string, ...flags: string[]): Promise<{ code: number, text: string }> {
    await fakeManagers(0)
    await rm(join(root, 'bin/bun'))
    const proc = Bun.spawn([process.execPath, CLI, 'init', join(root, name), '--plugins', 'cors', '--no-git', '--yes', ...flags], {
      env: { ...process.env, npm_config_user_agent: 'npm/10.9.0 node/v22.12.0 linux x64' }, stdout: 'pipe', stderr: 'pipe'
    })
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
    return { code: await proc.exited, text: stdout + stderr }
  }

  test('npx creates a Node project that npm installs and nothing in it calls Bun', async () => {
    const { code, text } = await initWithNpm('viaNpx', '--name', 'via-npx')
    expect(code).toBe(0)
    expect(await calls()).toEqual(['npm install'])
    expect(text).toContain('npm run dev')
    const { scripts } = JSON.parse(await readFile(join(root, 'viaNpx/package.json'), 'utf-8')) as { scripts: Record<string, string> }
    for (const script of Object.values(scripts)) expect(script).not.toMatch(/\bbun\b/)
    expect(await readFile(join(root, 'viaNpx/src/index.ts'), 'utf-8')).toContain('new AsterFlow()')
    const readme = await readFile(join(root, 'viaNpx/README.md'), 'utf-8')
    expect(readme).toContain('npm run dev')
    expect(readme).not.toContain('bun run')
  }, 30_000)

  test('a project that needs Bun stops before writing and names the flags', async () => {
    const { code, text } = await initWithNpm('needsBun', '--runtime', 'bun')
    expect(code).toBe(1)
    expect(text).toContain('--runtime node --use-npm')
    expect(existsSync(join(root, 'needsBun/package.json'))).toBe(false)
  }, 30_000)

  test('an unknown runtime and the removed --adapter flag fail without writing', async () => {
    const unknown = await initWithNpm('unknownRuntime', '--runtime', 'deno')
    expect(unknown.code).toBe(1)
    expect(unknown.text).toContain('Unknown runtime "deno". Available: bun, node')
    const removed = await initWithNpm('removedFlag', '--adapter', 'node')
    expect(removed.code).toBe(1)
    expect(removed.text).toContain('Unknown argument')
    for (const name of ['unknownRuntime', 'removedFlag']) expect(existsSync(join(root, name, 'package.json'))).toBe(false)
  }, 30_000)
})

describe('generated src/lib/env.ts', () => {
  test('refuses the placeholder of .env.example, accepts a real secret and loads .env on Node', async () => {
    const dir = join(root, 'secrets')
    await runInit({ directory: dir, plugins: 'jwt', runtime: 'node', install: false, git: false, yes: true })
    await writeFile(join(dir, 'probe.ts'), 'import { env } from \'./src/lib/env\'\nconsole.log(env.require(\'JWT_SECRET\'))\n')
    const run = async (command: string[], environment: Record<string, string>) => {
      const proc = Bun.spawn(command, { cwd: dir, env: { PATH: originalPath!, ...environment }, stdout: 'pipe', stderr: 'pipe' })
      const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
      return { code: await proc.exited, stdout: stdout.trim(), stderr }
    }
    const bundled = await Bun.build({ entrypoints: [join(dir, 'probe.ts')], target: 'node', outdir: dir, naming: 'probe.mjs' })
    expect(bundled.success).toBe(true)

    const generated = await run(['node', 'probe.mjs'], {})
    expect(generated.stdout).toMatch(/^[0-9a-f]{64}$/)

    await writeFile(join(dir, '.env'), await readFile(join(dir, '.env.example'), 'utf-8'))
    const placeholder = await run(['node', 'probe.mjs'], {})
    expect(placeholder.code).not.toBe(0)
    expect(placeholder.stderr).toContain('JWT_SECRET still has the placeholder')

    const real = await run(['node', 'probe.mjs'], { JWT_SECRET: 'from-the-environment' })
    expect(real.stdout).toBe('from-the-environment')

    await rm(join(dir, '.env'))
    expect((await run(['node', 'probe.mjs'], {})).stderr).toContain('JWT_SECRET is missing')
  })
})
