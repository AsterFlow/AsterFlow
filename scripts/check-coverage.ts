/**
 * Coverage gate: runs `bun test --coverage test`, prints Bun's report (with the
 * aggregate "All files" row) and fails unless every source file under
 * `core/`, `packages/`, `plugins/` and `dev/` reaches 100% line coverage.
 *
 * Bun only reports files that were loaded, so the gate also lists every
 * `src/**` file with runtime code (after TypeScript erasure) that is missing
 * from the report and not excluded by `coveragePathIgnorePatterns` in
 * `bunfig.toml`: a module no test imports fails the gate too.
 *
 * Usage: `bun run scripts/check-coverage.ts`
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Minimum line coverage, in percent, required for each gated file. */
const LINE_THRESHOLD = 100
/** Roots whose source files are gated. */
const GATED_ROOTS = ['core/', 'packages/', 'plugins/', 'dev/'] as const
const ROOT = join(import.meta.dir, '..')

/** One file row of Bun's text coverage report. */
interface CoverageRow {
  file: string
  functions: number
  lines: number
  uncovered: string
}

/**
 * Parses the text coverage table.
 *
 * @param plain - Report without ANSI colors.
 * @returns The "All files" row and one row per file.
 */
function parseReport(plain: string): { total: CoverageRow | undefined, files: CoverageRow[] } {
  const rows = plain.split('\n').flatMap((line): CoverageRow[] => {
    const cells = line.split('|').map((cell) => cell.trim())
    if (cells.length < 3) return []
    const [file = '', functions = '', lines = '', uncovered = ''] = cells
    if (!/^[\d.]+$/.test(functions) || !/^[\d.]+$/.test(lines)) return []
    return [{ file, functions: Number(functions), lines: Number(lines), uncovered }]
  })
  return { total: rows.find((row) => row.file === 'All files'), files: rows.filter((row) => row.file !== 'All files') }
}

/**
 * Reads `coveragePathIgnorePatterns` from `bunfig.toml`.
 *
 * @returns Globs compiled with `Bun.Glob`.
 */
function ignorePatterns(): Bun.Glob[] {
  const config = Bun.TOML.parse(readFileSync(join(ROOT, 'bunfig.toml'), 'utf-8')) as { test?: { coveragePathIgnorePatterns?: string[] } }
  return (config.test?.coveragePathIgnorePatterns ?? []).map((pattern) => new Bun.Glob(pattern))
}

/**
 * Lists gated source files that have runtime code once types are erased.
 *
 * @returns Repo-relative paths.
 */
function runtimeSourceFiles(): string[] {
  const transpiler = new Bun.Transpiler({ loader: 'ts' })
  const ignored = ignorePatterns()
  const files: string[] = []
  for (const root of GATED_ROOTS) {
    for (const file of new Bun.Glob(`${root}**/src/**/*.ts`).scanSync({ cwd: ROOT })) {
      if (file.includes('node_modules/') || file.endsWith('.d.ts')) continue
      if (ignored.some((glob) => glob.match(file))) continue
      const code = transpiler.transformSync(readFileSync(join(ROOT, file), 'utf-8'))
      if (code.replace(/export\s*\{\s*\};?/g, '').trim() !== '') files.push(file)
    }
  }
  return files.sort()
}

const result = spawnSync('bun', ['test', '--coverage', 'test/logic'], { cwd: ROOT, encoding: 'utf-8', maxBuffer: 256 * 1024 * 1024 })
const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
process.stdout.write(output)

if (result.status !== 0) process.exit(result.status ?? 1)

// eslint-disable-next-line no-control-regex
const { total, files } = parseReport(output.replace(/\x1b\[[0-9;]*m/g, ''))
if (!total) {
  console.error('Could not read the "All files" row of the coverage report.')
  process.exit(1)
}

const gated = files.filter((row) => GATED_ROOTS.some((root) => row.file.startsWith(root)))
const below = gated.filter((row) => row.lines < LINE_THRESHOLD)
const reported = new Set(files.map((row) => row.file))
const unloaded = runtimeSourceFiles().filter((file) => !reported.has(file))

console.log(`\nAggregate: functions ${total.functions.toFixed(2)}%, lines ${total.lines.toFixed(2)}% (${gated.length} gated files).`)

if (below.length > 0) {
  console.error(`\n${below.length} file(s) below ${LINE_THRESHOLD}% lines:`)
  for (const row of below) console.error(`  ${row.file}  ${row.lines.toFixed(2)}%  uncovered: ${row.uncovered || '(not listed by Bun)'}`)
}
if (unloaded.length > 0) {
  console.error(`\n${unloaded.length} source file(s) with runtime code were never loaded by the tests:`)
  for (const file of unloaded) console.error(`  ${file}`)
}
if (below.length > 0 || unloaded.length > 0) process.exit(1)

console.log(`Coverage OK: every gated file has ${LINE_THRESHOLD}% lines.`)
