import { afterEach, beforeAll, describe, expect, mock, spyOn, test } from 'bun:test'
import pkg from '../../../packages/cli/package.json'

/*
 * Covers the `asterflow` bin entry (`packages/cli/src/index.ts`). The entry
 * parses `process.argv` once at import time, and Bun's coverage does not merge
 * re-imported module instances, so `yargs` is replaced by a recorder: the entry
 * is imported once, then every command's builder and handler is invoked
 * directly. The recorded `.parse()` rejects, which drives the entry's error
 * path (message printed, exit code 1) on that single import. Handlers get arguments that make the real `run*` functions stop at
 * their first validation (exit code 1, nothing written to disk).
 */

/** One `.command()` registration captured from the entry. */
interface RecordedCommand {
  name: string
  builder: (yargs: unknown) => unknown
  handler: (argv: Record<string, unknown>) => unknown
}

/** Chainable stand-in for the `cmdYargs` passed to builders; records option names. */
function optionRecorder(names: string[]): unknown {
  const chain: Record<string, (name: string) => unknown> = {}
  chain.positional = (name) => { names.push(name); return chain }
  chain.option = (name) => { names.push(name); return chain }
  return chain
}

const commands: RecordedCommand[] = []
const versions: string[] = []

mock.module('yargs/helpers', () => ({ hideBin: (argv: string[]) => argv.slice(2) }))
mock.module('yargs', () => ({
  default: () => {
    const program: Record<string, (...args: never[]) => unknown> = {
      scriptName: () => program,
      command: (name: string, _description: string, builder: RecordedCommand['builder'], handler: RecordedCommand['handler']) => {
        commands.push({ name, builder, handler })
        return program
      },
      demandCommand: () => program,
      strict: () => program,
      version: (version: string) => {
        versions.push(version)
        return program
      },
      help: () => program,
      alias: () => program,
      parse: () => Promise.reject(new Error('parse failed'))
    }
    return program
  }
}))

/** Resolves once the entry's fire-and-forget IIFE settled (next macrotask). */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** Finds a captured command by its yargs name. */
const command = (name: string): RecordedCommand => {
  const found = commands.find((entry) => entry.name === name)
  if (!found) throw new Error(`command ${name} was not registered`)
  return found
}

/** What the entry printed and the exit code it set when the recorded parse failed. */
let entryError: { message: unknown, exitCode: typeof process.exitCode } | undefined

beforeAll(async () => {
  const error = spyOn(console, 'error').mockImplementation(() => {})
  try {
    await import('../../../packages/cli/src/index')
    await settle()
    entryError = { message: error.mock.lastCall?.[0], exitCode: process.exitCode }
  } finally {
    error.mockRestore()
    process.exitCode = 0
  }
})

afterEach(() => { process.exitCode = 0 })

describe('asterflow bin entry', () => {
  test('registers init, add, list and generate; a rejected parse prints the message and sets exit code 1', async () => {
    expect(entryError).toEqual({ message: 'parse failed', exitCode: 1 })
    expect(versions).toEqual([pkg.version])
    expect(commands.map((entry) => entry.name)).toEqual(['init [directory]', 'add <names..>', 'list', 'generate [directory]'])
    const options = Object.fromEntries(commands.map((entry) => {
      const names: string[] = []
      entry.builder(optionRecorder(names))
      return [entry.name.split(' ')[0], names]
    }))
    expect(options.init).toContain('use-bun')
    expect(options.add).toEqual(['names', 'examples', 'dry-run', 'install', 'directory'])
    expect(options.list).toEqual(['json'])
    expect(options.generate).toContain('tsconfig')
  })

  test('init handler maps the package-manager flags and --skip-install', async () => {
    const write = spyOn(process.stdout, 'write').mockImplementation(() => true)
    const error = spyOn(console, 'error').mockImplementation(() => {})
    try {
      for (const flag of ['useNpm', 'usePnpm', 'useYarn', 'useBun', 'none']) {
        await command('init [directory]').handler({ directory: '/definitely/not/a/real/path/app', yes: true, skipInstall: flag === 'none', [flag]: true })
        expect(process.exitCode).toBe(1)
        process.exitCode = 0
      }
    } finally {
      write.mockRestore()
      error.mockRestore()
    }
  })

  test('add, list and generate handlers call their commands', async () => {
    const write = spyOn(process.stdout, 'write').mockImplementation(() => true)
    const log = spyOn(console, 'log').mockImplementation(() => {})
    try {
      await command('add <names..>').handler({ names: [] })
      expect(process.exitCode).toBe(1)
      process.exitCode = 0
      await command('list').handler({ json: true })
      expect(String(log.mock.calls.at(-1)?.[0])).toContain('"cors"')
      await command('generate [directory]').handler({ directory: '/definitely/not/a/real/path', check: true })
      expect(process.exitCode).toBe(1)
    } finally {
      write.mockRestore()
      log.mockRestore()
    }
  })
})
