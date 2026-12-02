import type { BenchResult, Metric } from './results.ts'

/** Outcome of one metric: `''` when the change is within the noise, `info` when it never gates. */
export type Verdict = '' | 'info' | 'improved' | 'regression'

/** One metric present in both results. */
export interface MetricComparison {
  id: string
  before: Metric
  after: Metric
  /** Change in percent, positive meaning worse. */
  change: number
  verdict: Verdict
}

/** Tail and extreme metrics: too noisy for a fixed threshold on a few runs, so they never gate. */
const INFORMATIONAL = /(^latencyMax$|^latencyP999$|^gcCount$|^gcPause$| p99$)/

/** autocannon reports whole milliseconds, so one step of latency is rounding, not a change. */
const LATENCY_STEP_MS = 1

/**
 * Compares a result with its baseline. A metric changed only when it moved by
 * more than the threshold, by more than the run-to-run spread recorded in
 * either result and, for latencies, by more than 1 ms.
 */
export class ResultComparison {
  /**
   * @param baseline - Reference result.
   * @param latest - Result under test.
   * @param threshold - Tolerated change, in percent.
   */
  constructor(private readonly baseline: BenchResult, private readonly latest: BenchResult, private readonly threshold: number) {}

  /** @returns Why the two results cannot be compared; empty when they can. The commit is expected to differ. */
  environmentDifferences(): string[] {
    const { environment: before } = this.baseline
    const { environment: after } = this.latest
    if (!before || !after) return [`the ${before ? 'latest result' : 'baseline'} does not say where it was measured`]
    const pairs: Array<[string, unknown, unknown]> = [
      ['runtime', this.baseline.runtime, this.latest.runtime],
      ['cpu', before.cpu, after.cpu],
      ['cores', before.cores, after.cores],
      ['platform', before.platform, after.platform]
    ]
    return pairs.filter(([, a, b]) => a !== b).map(([name, a, b]) => `${name} is ${b}, baseline has ${a}`)
  }

  /** @returns Runtime and commits of both sides, for the report. */
  describe(): string {
    const side = ({ runtime, environment }: BenchResult): string => `${runtime} ${environment?.commit ?? 'unknown commit'}`
    return `${side(this.baseline)} -> ${side(this.latest)}`
  }

  /** @returns Every metric both results have. */
  metrics(): MetricComparison[] {
    return Object.entries(this.latest.metrics).flatMap(([id, after]) => {
      const before = this.baseline.metrics[id]
      if (!before) return []
      const change = ResultComparison.change(before, after)
      return [{ id, before, after, change, verdict: this.verdict(id, before, after, change) }]
    })
  }

  private verdict(id: string, before: Metric, after: Metric, change: number): Verdict {
    const spread = Math.max(ResultComparison.spread(this.baseline, id), ResultComparison.spread(this.latest, id))
    if (Math.abs(change) <= Math.max(this.threshold, spread)) return ''
    if (after.unit === 'ms' && Math.abs(after.value - before.value) <= LATENCY_STEP_MS) return ''
    if (INFORMATIONAL.test(id)) return 'info'
    return change > 0 ? 'regression' : 'improved'
  }

  private static change(before: Metric, after: Metric): number {
    if (before.value === after.value) return 0
    const worse = (after.value > before.value) === (before.better === 'lower')
    if (before.value === 0) return worse ? Infinity : -Infinity
    const size = Math.abs((after.value - before.value) / before.value) * 100
    return worse ? size : -size
  }

  private static spread(result: BenchResult, id: string): number {
    return (result.details as { spread?: Record<string, number> } | undefined)?.spread?.[id] ?? 0
  }
}
