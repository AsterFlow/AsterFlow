/**
 * Micro benchmark entry (mitata). Runs every `*.bench.ts` suite `--runs` times
 * (default 3) and writes `results/latest-micro-<runtime>.json`: the median avg
 * and p99 per benchmark (ns), with per-run values in `details.samples` and the
 * relative spread (max - min over median, percent) in `details.spread`.
 *
 * Usage: `bun micro/index.ts [--filter <regex>] [--runs 3]` or `node --import tsx micro/index.ts`.
 * With `--filter` only the timestamped file is written, so a partial run never replaces `latest-*`.
 * A benchmark that throws fails the run (exit code 1) and no result is written.
 */
import { run, type trial } from 'mitata'
import { parseArgs } from 'node:util'
import { runtimeName, writeResult, type Metric } from '../shared/results.ts'

const { values } = parseArgs({ options: { filter: { type: 'string' }, runs: { type: 'string', default: '3' } } })
const RUNS = Math.max(1, Number(values.runs))

/**
 * Median of a non-empty list.
 *
 * @param samples - Values.
 * @returns The median value.
 */
function median(samples: readonly number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

const samples: Record<string, number[]> = {}
/** Benchmarks that threw: mitata only prints them, so they would silently vanish from the result. */
const failures = new Map<string, unknown>()

/**
 * Records avg and p99 of every measured benchmark of a pass, and the ones that threw.
 *
 * @param trials - Trials returned by mitata.
 */
function collect(trials: readonly trial[]): void {
  for (const t of trials) {
    for (const entry of t.runs) {
      if (entry.error !== undefined) failures.set(entry.name, entry.error)
      if (!entry.stats) continue
      ;(samples[`${entry.name} avg`] ??= []).push(entry.stats.avg)
      ;(samples[`${entry.name} p99`] ??= []).push(entry.stats.p99)
    }
  }
}

/** Suites registered on every pass. */
const SUITES = ['router', 'pipeline', 'response', 'request', 'hooks', 'plugins'] as const

// mitata clears its registry after `run()`, so each pass re-imports the suites under a fresh URL.
for (let i = 0; i < RUNS; i++) {
  if (RUNS > 1) console.log(`\n--- run ${i + 1}/${RUNS} ---`)
  for (const suite of SUITES) await import(`./${suite}.bench.ts?run=${i}`)
  const { benchmarks } = await run(values.filter ? { filter: new RegExp(values.filter) } : {})
  collect(benchmarks)
}

if (failures.size > 0) {
  for (const [name, error] of failures) console.error(`benchmark "${name}" failed:`, error)
  console.error('no result written')
  process.exit(1)
}

const metrics: Record<string, Metric> = {}
const spread: Record<string, number> = {}
for (const [key, list] of Object.entries(samples)) {
  const mid = median(list)
  metrics[key] = { value: mid, unit: 'ns', better: 'lower' }
  spread[key] = mid === 0 ? 0 : ((Math.max(...list) - Math.min(...list)) / mid) * 100
}

const runtime = runtimeName()
const file = writeResult({ kind: 'micro', name: runtime.split('@')[0] ?? runtime, runtime, date: new Date().toISOString(), metrics, details: { runs: RUNS, samples, spread } }, values.filter !== undefined)
console.log(`\nresults -> ${file}`)
