/**
 * Extracts the TypeScript examples of the documentation, typechecks them against the
 * workspace sources and runs each one.
 *
 *   bun run scripts/check-docs.ts [file.md ...]     # default: README.md and docs/**
 *
 * The examples of one page are written to the same folder, so a block whose first line is
 * `// src/auth.ts` can be imported by the next ones. The words after `ts` change the check:
 * `no-run` only typechecks (needs a database, a terminal...) and `2.x` is code of the
 * previous major, which is not checked.
 */
import { $, Glob } from 'bun'
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join, normalize, relative, resolve } from 'node:path'

/** One fenced block of a page. */
export interface DocExample {
  /** Page the block comes from, relative to the repository. */
  page: string
  /** Line of the opening fence, from 1. */
  line: number
  /** Path inside the folder of the page. */
  file: string
  code: string
  run: boolean
}

/** Links and examples of the documentation pages. */
export class DocsChecker {
  readonly #root: string
  readonly #out: string

  constructor(root: string, out = join(root, '.cache', 'docs-check')) {
    this.#root = root
    this.#out = out
  }

  /** Markdown files checked when none is given. */
  async pages(): Promise<string[]> {
    const docs = await Array.fromAsync(new Glob('docs/**/*.md').scan({ cwd: this.#root }))
    return ['README.md', ...docs.sort()]
  }

  /**
   * TypeScript blocks of a page.
   *
   * @throws When two blocks of the page declare the same file, or one leaves its folder.
   */
  static extract(page: string, markdown: string): DocExample[] {
    const examples: DocExample[] = []
    const lines = markdown.split('\n')
    for (let index = 0; index < lines.length; index++) {
      const fence = /^```(\S*)\s*(.*)$/.exec(lines[index]!)
      if (!fence) continue
      const line = index + 1
      const code: string[] = []
      while (++index < lines.length && lines[index] !== '```') code.push(lines[index]!)
      const flags = fence[2]!.split(/\s+/)
      if (fence[1] !== 'ts' || flags.includes('2.x')) continue
      const file = normalize(/^\/\/ (\S+\.ts)$/.exec(code[0] ?? '')?.[1] ?? `example-${line}.ts`)
      if (file.startsWith('..')) throw new Error(`${page}:${line}: the example leaves its folder (${file})`)
      if (examples.some((example) => example.file === file)) throw new Error(`${page}:${line}: ${file} is declared twice`)
      examples.push({ page, line, file, code: code.join('\n'), run: !flags.includes('no-run') })
    }
    return examples
  }

  /** Relative links of a page that point to a missing file or heading. */
  async brokenLinks(page: string, markdown: string): Promise<string[]> {
    const broken: string[] = []
    for (const [, target] of markdown.replace(/^```[\s\S]*?^```/gm, '').matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z]+:/.test(target!)) continue
      const [path, anchor] = target!.split('#') as [string, string | undefined]
      const file = path ? resolve(this.#root, dirname(page), path) : join(this.#root, page)
      const content = path.endsWith('.md') || !path ? await Bun.file(file).text().catch(() => undefined) : (await Bun.file(file).exists()) || (await readdir(file).catch(() => undefined)) ? '' : undefined
      if (content === undefined || (anchor && !DocsChecker.headings(content).includes(anchor))) broken.push(`${page}: broken link ${target}`)
    }
    return broken
  }

  /** Anchors GitHub gives to the headings of a page. */
  static headings(markdown: string): string[] {
    return [...markdown.matchAll(/^#{1,6} (.+)$/gm)].map(([, title]) => title!.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-'))
  }

  /** Checks the pages; returns one message per problem. */
  async check(pages: readonly string[]): Promise<{ examples: DocExample[], problems: string[] }> {
    const examples: DocExample[] = []
    const problems: string[] = []
    for (const page of pages) {
      const markdown = await Bun.file(join(this.#root, page)).text()
      examples.push(...DocsChecker.extract(page, markdown))
      problems.push(...await this.brokenLinks(page, markdown))
    }
    await rm(this.#out, { recursive: true, force: true })
    for (const example of examples) {
      const path = this.#path(example)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, example.code + '\n')
    }
    if (examples.length > 0) problems.push(...await this.#typecheck(examples), ...await this.#run(examples))
    return { examples, problems }
  }

  #path(example: DocExample): string {
    return join(this.#out, example.page.replace(/\W+/g, '-'), example.file)
  }

  async #typecheck(examples: readonly DocExample[]): Promise<string[]> {
    const config = join(this.#out, 'tsconfig.json')
    await writeFile(config, JSON.stringify({
      extends: relative(this.#out, join(this.#root, 'tsconfig.json')),
      compilerOptions: { types: ['bun'] },
      files: examples.map((example) => relative(this.#out, this.#path(example))),
      exclude: []
    }))
    const result = await $`bun x tsc --noEmit -p ${config}`.cwd(this.#root).nothrow().quiet()
    return result.exitCode === 0 ? [] : [this.#located(result.stdout.toString().trim(), examples)]
  }

  async #run(examples: readonly DocExample[]): Promise<string[]> {
    const problems: string[] = []
    for (const example of examples.filter(({ run }) => run)) {
      const path = this.#path(example)
      const folder = join(this.#out, example.page.replace(/\W+/g, '-'))
      const child = Bun.spawn([process.execPath, join(import.meta.dir, 'docs-runner.ts'), path], {
        cwd: folder,
        env: { ...process.env, JWT_SECRET: 'j'.repeat(64), COOKIE_SECRET: 'c'.repeat(64), CSRF_SECRET: 's'.repeat(64) },
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: 15_000
      })
      const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
      if (code !== 0) problems.push(this.#located(`${example.page}:${example.line}: the example failed (exit ${code})\n${stdout}${stderr}`.trim(), examples))
    }
    return problems
  }

  /** Output with the generated files replaced by the page and line of the block. */
  #located(output: string, examples: readonly DocExample[]): string {
    return examples.reduce((text, example) => {
      const path = this.#path(example)
      const location = `${example.page}:${example.line} ${example.file}`
      return text.replaceAll(path, location).replaceAll(relative(this.#root, path), location)
    }, output)
  }
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, '..')
  const checker = new DocsChecker(root)
  const files = process.argv.slice(2).map((file) => relative(root, resolve(file)))
  const { examples, problems } = await checker.check(files.length > 0 ? files : await checker.pages())
  for (const problem of problems) console.error(problem)
  console.log(`${examples.length} examples (${examples.filter(({ run }) => run).length} run), ${problems.length} problems`)
  process.exit(problems.length > 0 ? 1 : 0)
}
