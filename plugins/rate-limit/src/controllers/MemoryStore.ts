import type { MemoryStoreEntry, MemoryStoreOptions } from '../types/memoryStore'
import type { RateLimitStore } from '../types/rateLimit'

/**
 * In-memory store (one process). It creates no timers: expired keys are
 * ignored on read and removed by an **incremental** sweep done
 * during the calls (at most `sweepBatchSize` entries per call, one
 * full pass every `sweepIntervalMs`), so no request pays a whole
 * O(n). `maxKeys` bounds the memory: when full, an **expired** key
 * among the `EVICTION_SCAN` oldest is dropped; without any, the oldest
 * (still alive) goes, and that client starts over from zero (the quota fails open).
 * Size `maxKeys` above the active clients per window.
 */
export class MemoryStore implements RateLimitStore {
  /** How many entries (from the oldest) are examined looking for an expired one before evicting a live one. */
  static readonly EVICTION_SCAN = 16

  readonly maxKeys: number
  readonly #entries = new Map<string, MemoryStoreEntry>()
  readonly #clock: () => number
  readonly #sweepIntervalMs: number
  readonly #sweepBatchSize: number
  #nextSweep: number
  /** Iterator of the sweep in progress (the `Map` tolerates deletions during iteration). */
  #cursor: IterableIterator<[string, MemoryStoreEntry]> | undefined
  readonly #onLiveEviction: ((key: string) => void) | undefined
  /** Default live-key eviction warning already emitted (once per store). */
  #warnedLiveEviction = false

  constructor(options: MemoryStoreOptions = {}) {
    const { clock = Date.now, sweepIntervalMs = 60_000, sweepBatchSize = 1_000, maxKeys = 100_000, onLiveEviction } = options
    if (typeof clock !== 'function') throw new TypeError('rate-limit: MemoryStore "clock" must be a function')
    if (typeof sweepIntervalMs !== 'number' || !Number.isFinite(sweepIntervalMs) || sweepIntervalMs < 0) {
      throw new TypeError(`rate-limit: MemoryStore "sweepIntervalMs" must be a finite number >= 0 (received ${String(sweepIntervalMs)})`)
    }
    if (!Number.isInteger(sweepBatchSize) || sweepBatchSize < 1) {
      throw new TypeError(`rate-limit: MemoryStore "sweepBatchSize" must be an integer >= 1 (received ${String(sweepBatchSize)})`)
    }
    if (!Number.isInteger(maxKeys) || maxKeys < 1) {
      throw new TypeError(`rate-limit: MemoryStore "maxKeys" must be an integer >= 1 (received ${String(maxKeys)})`)
    }
    if (onLiveEviction !== undefined && typeof onLiveEviction !== 'function') {
      throw new TypeError('rate-limit: MemoryStore "onLiveEviction" must be a function')
    }
    this.#onLiveEviction = onLiveEviction
    this.#clock = clock
    this.#sweepIntervalMs = sweepIntervalMs
    this.#sweepBatchSize = sweepBatchSize
    this.maxKeys = maxKeys
    this.#nextSweep = clock() + sweepIntervalMs
  }

  /** Stored keys (includes expired ones not swept yet). */
  get size(): number {
    return this.#entries.size
  }

  /**
   * @param now - Current time already read by the caller from the **same** clock
   *   (`RateLimiter` passes it to avoid a second clock read); defaults to the store clock.
   */
  increment(key: string, ttlMs: number, now?: number): number {
    if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new TypeError(`rate-limit: MemoryStore ttl must be a finite number of milliseconds > 0 (received ${String(ttlMs)})`)
    }
    now = this.#now(now)
    const entry = this.#entries.get(key)
    if (entry && entry.expiresAt > now) return ++entry.count

    // Expired: reinserts at the end, so the `Map` order follows the real age.
    if (entry) this.#entries.delete(key)
    else if (this.#entries.size >= this.maxKeys) this.#evict(now)
    this.#entries.set(key, { count: 1, expiresAt: now + ttlMs })
    return 1
  }

  /** @param now - See `increment`. */
  get(key: string, now?: number): number | undefined {
    now = this.#now(now)
    const entry = this.#entries.get(key)
    return entry && entry.expiresAt > now ? entry.count : undefined
  }

  reset(key: string): void {
    this.#entries.delete(key)
  }

  clear(): void {
    this.#entries.clear()
    this.#cursor = undefined
  }

  /**
   * Makes room: the first expired key among the `EVICTION_SCAN` oldest (the
   * `Map` keeps insertion order; TTLs differ between policies), otherwise the
   * oldest of all.
   */
  #evict(now: number): void {
    let oldest: string | undefined
    let examined = 0
    for (const [key, entry] of this.#entries) {
      oldest ??= key
      if (entry.expiresAt <= now) {
        this.#entries.delete(key)
        return
      }
      if (++examined >= MemoryStore.EVICTION_SCAN) break
    }
    this.#entries.delete(oldest as string)
    this.#reportLiveEviction(oldest as string)
  }

  /**
   * A live key was evicted: that client lost its count (key rotation,
   * e.g. IPv6 within a /64, can force this). Calls `onLiveEviction` on
   * every eviction; without it, emits a `process.emitWarning` only once.
   */
  #reportLiveEviction(key: string): void {
    if (this.#onLiveEviction) {
      this.#onLiveEviction(key)
      return
    }
    if (this.#warnedLiveEviction) return
    this.#warnedLiveEviction = true
    process.emitWarning(
      `rate-limit: MemoryStore reached maxKeys (${this.maxKeys}) with no expired key to drop; a live counter was evicted and that client's quota restarted. Increase maxKeys, keep ipv6Subnet enabled (default 56, or 64) instead of false, or use an external store.`,
      { code: 'ASTERFLOW_RATE_LIMIT_LIVE_EVICTION' }
    )
  }

  /** Current clock; advances the sweep by up to `sweepBatchSize` entries when the interval elapsed. */
  #now(clock?: number): number {
    const now = clock ?? this.#clock()
    if (now < this.#nextSweep) return now

    this.#cursor ??= this.#entries.entries()
    for (let examined = 0; examined < this.#sweepBatchSize; examined++) {
      const next = this.#cursor.next()
      if (next.done) {
        // Full pass: the next one only starts after the interval.
        this.#cursor = undefined
        this.#nextSweep = now + this.#sweepIntervalMs
        return now
      }
      const [key, entry] = next.value
      if (entry.expiresAt <= now) this.#entries.delete(key)
    }
    return now
  }
}
