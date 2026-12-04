import { Adapter } from '@asterflow/adapter'
import { Mixin, Plugin } from '@asterflow/plugin'
import { Routes } from '@asterflow/router'
import { AsterFlowInstance } from 'asterflow'
import type { SpanBucket, TraceSpanSummary } from './types/trace'

/** Aggregates span durations in memory, bounded by a ring buffer per span. */
export class TraceCollector {
  readonly #spans = new Map<string, SpanBucket>()

  /** @param capacity - Samples retained per span for percentiles (oldest are overwritten). */
  constructor(readonly capacity = 100_000) {}

  /**
   * Plugin that times the requests of one app from outside, with mixins:
   * `match` (every route lookup), `handler` (body, middlewares, schemas and handler),
   * `onSend` (hooks), `send` (writing the response), `onFinal` (hooks) and `total`
   * (the whole dispatch).
   */
  plugin() {
    return Plugin.create({ name: 'trace' }).mixin(
      Mixin.into(Routes)
        .around('match', (proceed, ...args) => this.time('match', () => proceed(...args))),
      Mixin.into(AsterFlowInstance)
        .around('runHandler', (proceed, ...args) => this.time('handler', () => proceed(...args)))
        .around('handleSend', (proceed, ...args) => this.time('onSend', () => proceed(...args))),
      Mixin.into(Adapter)
        .around('dispatch', (proceed, request, send, refusal) => this.time('total', () =>
          proceed(request, (...args) => this.time('send', () => send(...args)), refusal)))
        // Not `handleFinal` of the app: replacing it turns off the core shortcut for apps without `onFinal` hooks.
        .around('finalHook', (proceed, ...args) => this.time('onFinal', () => proceed(...args)))
    )
  }

  /**
   * Runs `run` and records how long it took; a `Promise` is timed until it settles.
   * A synchronous throw records nothing.
   *
   * @param name - Span name.
   * @param run - Work to measure.
   * @returns What `run` returned, untouched.
   */
  time<T>(name: string, run: () => T): T {
    const start = performance.now()
    const done = (): void => this.record(name, performance.now() - start)
    const result = run()
    if (result instanceof Promise) void result.then(done, done)
    else done()
    return result
  }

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

  /** @returns Count, mean, p50, p99 and max of every span, in milliseconds. */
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

  /** @returns `summary()` as JSON text. */
  dump(): string {
    return JSON.stringify(this.summary(), null, 2)
  }
}

/**
 * Nearest-rank percentile of an ascending sorted array.
 *
 * @param sorted - Ascending samples.
 * @param p - Percentile in `[0, 100]`.
 * @returns The sample at that rank, or 0 without samples.
 */
export function percentile(sorted: ArrayLike<number>, p: number): number {
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[rank] ?? 0
}
