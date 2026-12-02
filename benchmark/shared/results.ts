/**
 * Result files shared by every suite: one JSON document per run, written to
 * `benchmark/results/` both timestamped and as `latest-<kind>-<name>.json`,
 * which `compare.ts` diffs against `baseline-<kind>-<name>.json`.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { arch, cpus, platform } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Directory holding every result file. */
export const RESULTS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'results')

/** Which direction of change is an improvement for a metric. */
export type Better = 'lower' | 'higher'

/** One comparable number of a run. */
export interface Metric {
  value: number
  unit: string
  better: Better
}

/** Where a result was measured. Results of different machines or runtimes cannot be compared. */
export interface BenchEnvironment {
  /** CPU model as the OS reports it. */
  cpu: string
  cores: number
  /** `linux-x64` style. */
  platform: string
  /** Measured commit, followed by `+changes` when the working tree had local changes. */
  commit: string
}

/** Serialized run of a suite. */
export interface BenchResult {
  kind: 'micro' | 'http'
  name: string
  /** `bun@<version>` or `node@<version>` of the measured process. */
  runtime: string
  date: string
  /** Filled by {@link writeResult}; absent in files written by older versions. */
  environment?: BenchEnvironment
  /** Metrics compared by `compare.ts`, keyed by a stable id. */
  metrics: Record<string, Metric>
  /** Raw, non-compared details (runtime stats, trace spans, tool output). */
  details?: unknown
}

/**
 * Name of the runtime executing this process.
 *
 * @returns `bun@<version>` or `node@<version>`.
 */
export function runtimeName(): string {
  return typeof Bun !== 'undefined' ? `bun@${Bun.version}` : `node@${process.versions.node}`
}

/**
 * Describes the machine and the source being measured.
 *
 * @returns CPU, platform and commit.
 */
export function readEnvironment(): BenchEnvironment {
  const git = (...args: string[]): string => spawnSync('git', args, { cwd: RESULTS_DIR, encoding: 'utf8' }).stdout?.trim() ?? ''
  const list = cpus()
  return {
    cpu: list[0]?.model ?? 'unknown',
    cores: list.length,
    platform: `${platform()}-${arch()}`,
    commit: `${git('rev-parse', '--short', 'HEAD') || 'unknown'}${git('status', '--porcelain', '--untracked-files=no') ? '+changes' : ''}`
  }
}

/**
 * Writes a result as `<kind>-<name>-<timestamp>.json` and `latest-<kind>-<name>.json`.
 *
 * @param result - Run to persist.
 * @param partial - Only part of the suite ran: `latest-*` (compared and promoted as a whole) is kept.
 * @returns Path of the timestamped file.
 */
export function writeResult(result: BenchResult, partial = false): string {
  mkdirSync(RESULTS_DIR, { recursive: true })
  const text = `${JSON.stringify({ ...result, environment: result.environment ?? readEnvironment() }, null, 2)}\n`
  const stamp = result.date.replace(/[:.]/g, '-')
  const file = join(RESULTS_DIR, `${result.kind}-${result.name}-${stamp}.json`)
  writeFileSync(file, text)
  if (!partial) writeFileSync(join(RESULTS_DIR, `latest-${result.kind}-${result.name}.json`), text)
  return file
}
