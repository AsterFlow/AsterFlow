/**
 * In-process runtime sampler for the HTTP server: memory, GC and event loop lag.
 *
 * GC: Node reports every collection through `PerformanceObserver` (`'gc'` entries).
 * Bun does not emit them, so on Bun GC is reported as unsupported and the JSC heap
 * statistics (`bun:jsc` `heapStats()`) are attached instead.
 */
import { monitorEventLoopDelay, PerformanceObserver, type IntervalHistogram } from 'node:perf_hooks'

/** Nanoseconds per millisecond (histograms report nanoseconds). */
const NS_PER_MS = 1e6
/** Sampling interval of the event loop histogram, in milliseconds. */
const LOOP_RESOLUTION_MS = 10

/**
 * Converts a histogram value to lag in milliseconds: each sample is the full
 * timer interval, so the resolution is subtracted.
 *
 * @param ns - Histogram value in nanoseconds.
 * @returns Lag beyond the timer interval, in milliseconds.
 */
const lag = (ns: number): number => Math.max(0, ns / NS_PER_MS - LOOP_RESOLUTION_MS)

/** Snapshot returned by `RuntimeMonitor.snapshot()`; times in milliseconds, sizes in bytes. */
export interface RuntimeSnapshot {
  rss: number
  heapUsed: number
  heapTotal: number
  external: number
  gc: { supported: true, count: number, totalPause: number, maxPause: number } | { supported: false }
  eventLoopLag: { mean: number, p50: number, p99: number, max: number }
  /** JSC heap statistics, only on Bun. */
  jsc?: { heapSize: number, heapCapacity: number, objectCount: number }
}

/**
 * Samples GC and event loop delay from `start()` until `reset()`/`stop()`.
 */
export class RuntimeMonitor {
  readonly #loop: IntervalHistogram = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS })
  #observer: PerformanceObserver | undefined
  #gcCount = 0
  #gcPause = 0
  #gcMax = 0

  /** Starts sampling. */
  start(): void {
    this.#loop.enable()
    if (typeof Bun !== 'undefined') return
    this.#observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        this.#gcCount++
        this.#gcPause += entry.duration
        if (entry.duration > this.#gcMax) this.#gcMax = entry.duration
      }
    })
    this.#observer.observe({ entryTypes: ['gc'] })
  }

  /** Zeroes GC counters and the event loop histogram (e.g. after warm-up). */
  reset(): void {
    this.#loop.reset()
    this.#gcCount = 0
    this.#gcPause = 0
    this.#gcMax = 0
  }

  /** Stops sampling. */
  stop(): void {
    this.#loop.disable()
    this.#observer?.disconnect()
  }

  /**
   * Current values since the last `reset()`.
   *
   * @returns Memory, GC and event loop figures.
   */
  async snapshot(): Promise<RuntimeSnapshot> {
    const memory = process.memoryUsage()
    const loop = this.#loop
    const snapshot: RuntimeSnapshot = {
      rss: memory.rss,
      heapUsed: memory.heapUsed,
      heapTotal: memory.heapTotal,
      external: memory.external,
      gc: this.#observer ? { supported: true, count: this.#gcCount, totalPause: this.#gcPause, maxPause: this.#gcMax } : { supported: false },
      eventLoopLag: {
        mean: loop.count > 0 ? lag(loop.mean) : 0,
        p50: lag(loop.percentile(50)),
        p99: lag(loop.percentile(99)),
        max: lag(loop.max)
      }
    }
    if (typeof Bun !== 'undefined') {
      const { heapStats } = await import('bun:jsc')
      const stats = heapStats()
      snapshot.jsc = { heapSize: stats.heapSize, heapCapacity: stats.heapCapacity, objectCount: stats.objectCount }
    }
    return snapshot
  }
}
