import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * Interactive `init` flow: @clack/prompts and ci-info are replaced to
 * answer the questions in order (no TTY).
 */

const CANCEL = Symbol('cancel')
const answers: unknown[] = []
const asked: Array<{ kind: string, options: Record<string, unknown> }> = []
const notes: string[] = []

const ask = (kind: string) => async (options: Record<string, unknown>): Promise<unknown> => {
  asked.push({ kind, options })
  if (kind === 'text') (options.validate as (value: string) => unknown)('')
  return answers.shift()
}
const silent = (): void => {}

mock.module('ci-info', () => ({ default: { isCI: false }, isCI: false }))
mock.module('@clack/prompts', () => ({
  intro: silent,
  outro: silent,
  cancel: silent,
  note: (message: string) => { notes.push(message) },
  isCancel: (value: unknown) => value === CANCEL,
  text: ask('text'),
  select: ask('select'),
  confirm: ask('confirm'),
  multiselect: ask('multiselect'),
  groupMultiselect: ask('groupMultiselect'),
  spinner: () => ({ start: silent, stop: silent, message: silent }),
  log: { info: silent, step: silent, success: silent, error: silent, warn: silent, message: silent }
}))

const { runInit } = await import('../../../packages/cli/src/commands/init')

const originalArgv = process.argv
const originalFetch = globalThis.fetch
const originalPath = process.env.PATH
let root = ''

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'asterflow-cli-prompts-'))
})

afterEach(() => {
  process.argv = originalArgv
  process.env.PATH = originalPath
  globalThis.fetch = originalFetch
  process.exitCode = 0
  answers.length = 0
  asked.length = 0
  notes.length = 0
})

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

function offline(): void {
  globalThis.fetch = Object.assign(async () => new Response(null, { status: 500 }), { preconnect: async () => {} })
}

/** Fake `bun` on the PATH: the install "works" without network. */
async function fakeInstaller(exitCode: number): Promise<void> {
  const bin = join(root, `bin-${exitCode}`)
  await mkdir(bin, { recursive: true })
  await writeFile(join(bin, 'bun'), `#!/bin/sh\nexit ${exitCode}\n`)
  await chmod(join(bin, 'bun'), 0o755)
  process.env.PATH = `${bin}:/usr/bin:/bin`
}

describe('interactive init', () => {
  test('asks for every option, grouped plugins, examples, install and git', async () => {
    process.argv = ['bun', 'asterflow']
    offline()
    await fakeInstaller(0)
    answers.push('prompted-app', 'node', ['auth', 'websocket'], ['hello', 'ws-echo', 'admin'], true, false)
    const target = join(root, 'prompted')

    await runInit({ directory: target, packageManager: 'bun' })

    expect(asked.map((entry) => entry.kind)).toEqual(['text', 'select', 'groupMultiselect', 'multiselect', 'confirm', 'confirm'])
    const groups = asked[2]!.options.options as Record<string, Array<{ value: string }>>
    expect(Object.values(groups).flat().map((option) => option.value).sort()).toHaveLength(15)
    // offered examples include the resolved dependencies (cookie, jwt)
    const offered = (asked[3]!.options.options as Array<{ value: string }>).map((option) => option.value)
    expect(offered).toEqual(expect.arrayContaining(['login', 'me', 'cookie-set', 'admin', 'ws-echo']))

    const entry = await readFile(join(target, 'src/index.ts'), 'utf-8')
    expect(entry).toContain('new AsterFlow()')
    expect(entry).toContain('  .controller(hello)\n  .controller(admin)\n  .controller(wsEcho)\n')
    expect(entry).not.toContain('login')
    expect(existsSync(join(target, 'src/examples/wsEcho.ts'))).toBe(true)
    expect(existsSync(join(target, 'src/lib/jwt.ts'))).toBe(true)
    expect(JSON.parse(await readFile(join(target, 'package.json'), 'utf-8')).name).toBe('prompted-app')
  })

  test('explains defaults when only some flags are given, and reports install failures', async () => {
    process.argv = ['bun', 'asterflow', '--name', 'x']
    offline()
    await fakeInstaller(1)
    await runInit({ directory: join(root, 'explained'), name: 'explained' })
    expect(notes.join('\n')).toContain('--runtime <id>   bun')
    expect(notes.join('\n')).toContain('--routes <ids>   hello,upload')
    expect(notes.join('\n')).toContain('--no-git')

    notes.length = 0
    await runInit({ directory: join(root, 'explained-none'), name: 'explained-none', runtime: 'bun', plugins: 'helmet', routes: 'none', install: false, git: false })
    expect(notes.join('\n')).not.toContain('--runtime <id>')
  })

  test('cancelling at any prompt stops without scaffolding', async () => {
    process.argv = ['bun', 'asterflow']
    const prefixes: unknown[][] = [[], ['a'], ['a', 'bun'], ['a', 'bun', []], ['a', 'bun', [], []], ['a', 'bun', [], [], true]]
    for (const [index, prefix] of prefixes.entries()) {
      answers.length = 0
      answers.push(...prefix, CANCEL)
      const target = join(root, `cancel-${index}`)
      await runInit({ directory: target })
      expect(existsSync(join(target, 'package.json'))).toBe(false)
    }
  })

  test('a Bun project stops before writing when Bun is not on the PATH', async () => {
    process.argv = ['bun', 'asterflow']
    process.env.PATH = root
    answers.push('a', 'bun', ['cors'], ['hello'], true)
    const target = join(root, 'without-bun')
    await runInit({ directory: target, packageManager: 'npm' })
    expect(asked[1]!.options.initialValue).toBe('node')
    expect(process.exitCode).toBe(1)
    expect(existsSync(join(target, 'package.json'))).toBe(false)
  })

  test('refuses non-writable parents and non-empty folders', async () => {
    await runInit({ directory: '/definitely/not/a/real/path/app', yes: true })
    expect(process.exitCode).toBe(1)
    process.exitCode = 0
    const busy = join(root, 'busy')
    await mkdir(busy, { recursive: true })
    await writeFile(join(busy, 'index.ts'), '')
    const log = console.log
    console.log = silent
    await runInit({ directory: busy, yes: true })
    console.log = log
    expect(process.exitCode).toBe(1)
  })
})
