/**
 * Compares every `results/latest-<id>.json` with `results/baseline-<id>.json`
 * and flags regressions beyond the threshold (default 10%). Exits with code 1
 * when any metric regressed, or when a pair was measured on different machines
 * or runtime versions.
 *
 * Usage: `bun compare.ts [--threshold 10] [--promote] [--force]`
 * `--promote` copies each latest result over its baseline (after reviewing a run).
 * `--force` compares results of different environments anyway.
 */
import { copyFileSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { ResultComparison } from './shared/comparison.ts'
import { RESULTS_DIR, type BenchResult } from './shared/results.ts'

const { values } = parseArgs({
  options: {
    threshold: { type: 'string', default: '10' },
    promote: { type: 'boolean', default: false },
    force: { type: 'boolean', default: false }
  }
})
const threshold = Number(values.threshold)

const read = (file: string): BenchResult => JSON.parse(readFileSync(file, 'utf8')) as BenchResult

const latest = existsSync(RESULTS_DIR) ? readdirSync(RESULTS_DIR).filter((f) => f.startsWith('latest-') && f.endsWith('.json')) : []
let regressions = 0
let compared = 0
let refused = 0

for (const file of latest) {
  const id = file.slice('latest-'.length)
  const baselineFile = join(RESULTS_DIR, `baseline-${id}`)
  if (values.promote) {
    copyFileSync(join(RESULTS_DIR, file), baselineFile)
    console.log(`promoted ${file} -> baseline-${id}`)
    continue
  }
  if (!existsSync(baselineFile)) {
    console.log(`skip ${id}: no baseline (run with --promote to create one)`)
    continue
  }

  const comparison = new ResultComparison(read(baselineFile), read(join(RESULTS_DIR, file)), threshold)
  const differences = comparison.environmentDifferences()
  if (differences.length > 0 && !values.force) {
    refused++
    console.error(`refused ${id}: ${differences.join('; ')}`)
    continue
  }

  compared++
  console.log(`\n${id} (${comparison.describe()})`)
  for (const { id: metric, before, after, change, verdict } of comparison.metrics()) {
    if (verdict === 'regression') regressions++
    const label = verdict === 'regression' ? 'REGRESSION' : verdict
    console.log(`  ${metric.padEnd(40)} ${before.value.toFixed(2).padStart(14)} -> ${after.value.toFixed(2).padStart(14)} ${after.unit.padEnd(6)} ${(change > 0 ? '+' : '') + change.toFixed(1)}% ${label}`)
  }
}

if (!values.promote) {
  console.log(`\n${compared} result(s) compared, ${regressions} regression(s) over ${threshold}%, ${refused} refused`)
  if (refused > 0) console.log('Measure a baseline on this machine (--promote), or pass --force.')
  if (regressions > 0 || refused > 0) process.exit(1)
}
