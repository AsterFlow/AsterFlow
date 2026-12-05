import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runGenerate } from '../../../packages/cli/src/commands/generate'

// Covers the error/empty/watch branches of `asterflow generate` (used by every fs example).
let root = ''
const lines: string[] = []
let outSpy: ReturnType<typeof spyOn>
let logSpy: ReturnType<typeof spyOn>
let errSpy: ReturnType<typeof spyOn>

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'asterflow-cli-generate-'))
  const capture = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); return true }
  outSpy = spyOn(process.stdout, 'write').mockImplementation(capture as never)
  logSpy = spyOn(console, 'log').mockImplementation(capture as never)
  errSpy = spyOn(console, 'error').mockImplementation(capture as never)
})

afterAll(async () => {
  outSpy.mockRestore(); logSpy.mockRestore(); errSpy.mockRestore()
  process.exitCode = 0
  await rm(root, { recursive: true, force: true })
})

describe('asterflow generate', () => {
  test('missing routes dir reports an error and sets exitCode', async () => {
    lines.length = 0
    process.exitCode = 0
    const out = join(root, 'nope.gen.ts')
    await runGenerate({ directory: join(root, 'nope'), out })
    expect(process.exitCode).toBe(1)
    const output = lines.join('\n')
    expect(output).toContain(`Failed to generate route manifest from ${join(root, 'nope')}:`)
    expect(output).toContain('directory not found')
    expect(output).toContain('first argument')
    expect(output).not.toContain('Generated')
    expect(existsSync(out)).toBe(false)
    process.exitCode = 0
  })

  test('routes dir that is a regular file fails with exitCode 1', async () => {
    const file = join(root, 'not-a-dir.ts')
    await writeFile(file, 'export {}\n')
    const out = join(root, 'file.gen.ts')
    lines.length = 0
    process.exitCode = 0
    await runGenerate({ directory: file, out })
    expect(process.exitCode).toBe(1)
    expect(lines.join('\n')).toContain(`Failed to generate route manifest from ${file}:`)
    expect(lines.join('\n')).not.toContain('directory not found')
    expect(lines.join('\n')).not.toContain('Generated')
    expect(existsSync(out)).toBe(false)
    process.exitCode = 0
  })

  test('empty routes dir does not crash', async () => {
    const dir = join(root, 'empty')
    await mkdir(dir)
    lines.length = 0
    await runGenerate({ directory: dir, out: join(root, 'empty.gen.ts') })
    expect(lines.join('\n').length).toBeGreaterThan(0)
    process.exitCode = 0
  })

  test('watch mode keeps the error non-fatal and regenerates on change', async () => {
    const dir = join(root, 'watched')
    await mkdir(dir)
    const out = join(root, 'watched.gen.ts')
    process.exitCode = 0
    lines.length = 0
    const watcher = await runGenerate({ directory: dir, out, watch: true })
    expect(lines.join('\n')).toContain('Watching')
    expect(process.exitCode).toBe(0)
    await writeFile(join(dir, 'index.ts'), 'export default {}\n')
    const until = Date.now() + 3000
    while (Date.now() < until && !lines.slice(1).some((l) => l.includes('Generated'))) await Bun.sleep(50)
    expect(lines.slice(1).some((l) => l.includes('Generated'))).toBe(true)
    await watcher!.close()
    const before = await readFile(out, 'utf-8')
    await writeFile(join(dir, 'later.ts'), 'export default {}\n')
    await Bun.sleep(250)
    expect(await readFile(out, 'utf-8')).toBe(before)
  })

  test('--check compares routes.gen.ts: fresh, missing, stale and harmless edits', async () => {
    const dir = join(root, 'checked')
    await mkdir(dir)
    await writeFile(join(dir, 'index.ts'), 'export default {}\n')
    const out = join(root, 'checked.gen.ts')
    const check = async (): Promise<typeof process.exitCode> => {
      process.exitCode = 0
      await runGenerate({ directory: dir, out, check: true })
      const code = process.exitCode
      process.exitCode = 0
      return code
    }
    expect(await check()).toBe(1)
    expect(lines.at(-1)).toContain('is missing')
    expect(existsSync(out)).toBe(false)

    await runGenerate({ directory: dir, out })
    expect(await check()).toBe(0)
    await writeFile(join(dir, 'index.ts'), '// a comment above the handler\nexport default {}\n')
    expect(await check()).toBe(0)

    await writeFile(join(dir, 'users.ts'), 'export default {}\n')
    expect(await check()).toBe(1)
    expect(lines.at(-1)).toContain('is stale')
    expect(await readFile(out, 'utf-8')).not.toContain('users')
  })

  test('--check on a missing routes directory fails', async () => {
    process.exitCode = 0
    await runGenerate({ directory: join(root, 'nope'), out: join(root, 'nope.gen.ts'), check: true })
    expect(process.exitCode).toBe(1)
    process.exitCode = 0
  })
})
