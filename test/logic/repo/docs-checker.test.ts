import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { DocsChecker } from '../../../scripts/check-docs'

const REPO = resolve(import.meta.dir, '../../..')
/** Inside the repository, so the examples resolve the packages as `docs/` does. */
const ROOT = join(REPO, '.cache', `docs-checker-test-${process.pid}`)

beforeAll(async () => {
  await mkdir(join(ROOT, 'docs'), { recursive: true })
  await writeFile(join(ROOT, 'tsconfig.json'), await readFile(join(REPO, 'tsconfig.json'), 'utf-8'))
  for (const name of ['node_modules', 'packages', 'plugins', 'core']) await symlink(join(REPO, name), join(ROOT, name), 'dir')
})
afterAll(() => rm(ROOT, { recursive: true, force: true }))

async function check(markdown: string) {
  await writeFile(join(ROOT, 'docs', 'page.md'), markdown)
  return new DocsChecker(ROOT).check(['docs/page.md'])
}

describe('DocsChecker', () => {
  test('extracts the TypeScript blocks, with their file and flags', () => {
    const examples = DocsChecker.extract('a.md', [
      '```ts', '// src/app.ts', 'export {}', '```',
      '```ts no-run', 'export {}', '```',
      '```ts 2.x', 'app.method()', '```',
      '```bash', 'bun dev', '```'
    ].join('\n'))
    expect(examples.map(({ file, line, run }) => ({ file, line, run }))).toEqual([
      { file: 'src/app.ts', line: 1, run: true },
      { file: 'example-5.ts', line: 5, run: false }
    ])
  })

  test('refuses a file declared twice or outside the folder of the page', () => {
    const block = '```ts\n// a.ts\n```\n'
    expect(() => DocsChecker.extract('a.md', block + block)).toThrow('a.md:4: a.ts is declared twice')
    expect(() => DocsChecker.extract('a.md', '```ts\n// ../../a.ts\n```')).toThrow('leaves its folder')
  })

  test('reports broken links and headings, and ignores external ones', async () => {
    const { problems } = await check('# My `page`\n[a](#my-page) [b](https://x.test) [c](page.md#nope) [d](../docs) [e](gone.md)')
    expect(problems).toEqual(['docs/page.md: broken link page.md#nope', 'docs/page.md: broken link gone.md'])
  })

  test('a type error and a failed assertion are reported at the line of the block', async () => {
    const { problems } = await check('text\n```ts no-run\nconst a: string = 1\n```\n```ts\nconsole.assert(false, "wrong")\n```\n')
    expect(problems).toHaveLength(2)
    expect(problems[0]).toContain('docs/page.md:2 example-2.ts(1,7): error TS2322')
    expect(problems[1]).toContain('docs/page.md:5: the example failed (exit 1)')
    expect(problems[1]).toContain('console.assert failed wrong')
  }, 60_000)

  test('servers of the examples use a free port, reached with the documented one', async () => {
    const { problems, examples } = await check([
      '```ts',
      'import { createServer } from \'node:http\'',
      'await new Promise<void>((resolve) => createServer((_, response) => response.end(\'node\')).listen(3000, resolve))',
      'Bun.serve({ port: 3001, fetch: () => new Response(\'bun\') })',
      'console.assert(await (await fetch(\'http://localhost:3000\')).text() === \'node\')',
      'console.assert(await (await fetch(\'http://localhost:3001\')).text() === \'bun\')',
      '```'
    ].join('\n'))
    expect({ problems, count: examples.length }).toEqual({ problems: [], count: 1 })
  }, 60_000)

  test('the documentation of the repository has no broken link', async () => {
    const checker = new DocsChecker(REPO)
    const pages = [...await checker.pages(), 'CHANGELOG.md', 'VERSIONING.md', 'packages/cli/README.md', 'plugins/fs/README.md', 'plugins/openapi/README.md']
    const broken = await Promise.all(pages.map(async (page) => checker.brokenLinks(page, await readFile(join(REPO, page), 'utf-8'))))
    expect(broken.flat()).toEqual([])
    expect(existsSync(join(REPO, 'docs/migration/2.x-to-3.0.md'))).toBe(true)
  })
})
