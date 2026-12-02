/**
 * Opt-in request pipeline tracing.
 *
 * `TRACE_ENABLED` is read once, at module load, from `ASTERFLOW_TRACE=1`. Every
 * call site is written as `if (TRACE_ENABLED) ...` (or `TRACE_ENABLED ? now() : 0`),
 * so with tracing off the cost is a branch on a constant the JIT folds away.
 */

/** Pipeline phases measured by the core and the adapters. */
export type TracePhase = 'match' | 'onRequest' | 'parse' | 'handler' | 'onResponse' | 'onSend' | 'write' | 'onFinal'

/** Aggregated durations of one span, in milliseconds. */
export interface TraceSpanSummary {
  /** Number of recorded samples (including those evicted from the reservoir). */
  count: number
  /** Mean of every recorded sample. */
  mean: number
  /** Median of the retained samples. */
  p50: number
  /** 99th percentile of the retained samples. */
  p99: number
  /** Largest recorded sample. */
  max: number
}

/** Per-span state: running totals plus a bounded ring of samples for percentiles. */
interface SpanBucket {
  count: number
  total: number
  max: number
  samples: Float64Array
}

/**
 * Aggregates span durations in memory, bounded by a per-span ring buffer.
 */
export class TraceCollector {
  readonly #spans = new Map<string, SpanBucket>()

  /**
   * @param capacity - Samples retained per span for percentiles (oldest are overwritten).
   */
  constructor(readonly capacity = 100_000) {}

  /**
   * Records one duration.
   *
   * @param name - Span name.
   * @param duration - Duration in milliseconds.
   */
  record(name: string, duration: number): void {
    let bucket = this.#spans.get(name)
    if (!bucket) {
      bucket = { count: 0, total: 0, max: 0, samples: new Float64Array(this.capacity) }
      this.#spans.set(name, bucket)
    }
    bucket.samples[bucket.count % this.capacity] = duration
    bucket.count++
    bucket.total += duration
    if (duration > bucket.max) bucket.max = duration
  }

  /** Drops every recorded sample. */
  reset(): void {
    this.#spans.clear()
  }

  /**
   * Summary of every span, keyed by name.
   *
   * @returns Count, mean, p50, p99 and max per span (milliseconds).
   */
  summary(): Record<string, TraceSpanSummary> {
    const out: Record<string, TraceSpanSummary> = {}
    for (const [name, bucket] of this.#spans) {
      const sorted = bucket.samples.slice(0, Math.min(bucket.count, this.capacity)).sort()
      out[name] = {
        count: bucket.count,
        mean: bucket.total / bucket.count,
        p50: percentile(sorted, 50),
        p99: percentile(sorted, 99),
        max: bucket.max
      }
    }
    return out
  }

  /**
   * Summary serialized as JSON.
   *
   * @returns The JSON text of `summary()`.
   */
  dump(): string {
    return JSON.stringify(this.summary(), null, 2)
  }
}

/**
 * Nearest-rank percentile of an ascending sorted array.
 *
 * @param sorted - Ascending samples (non-empty).
 * @param p - Percentile in `[0, 100]`.
 * @returns The sample at that rank.
 */
export function percentile(sorted: ArrayLike<number>, p: number): number {
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[rank] ?? 0
}

/** `true` when the process started with `ASTERFLOW_TRACE=1`; read once. */
export const TRACE_ENABLED: boolean = typeof process !== 'undefined' && process.env.ASTERFLOW_TRACE === '1'

/** Process-wide collector fed by the pipeline when `TRACE_ENABLED`. */
export const tracer = new TraceCollector()

/**
 * Closes a span on the process-wide `tracer` (call sites guard it with `TRACE_ENABLED`).
 *
 * @param phase - Pipeline phase that just finished.
 * @param start - `performance.now()` at the start of the phase.
 * @returns The end timestamp, which starts the next phase.
 */
export function traceSpan(phase: TracePhase, start: number): number {
  const now = performance.now()
  tracer.record(phase, now - start)
  return now
}
