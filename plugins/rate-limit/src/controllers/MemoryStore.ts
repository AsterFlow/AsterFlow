import { LRUCache } from 'lru-cache'
import type { MemoryStoreEntry, MemoryStoreOptions } from '../types/memoryStore'
import type { RateLimitStore } from '../types/rateLimit'

/**
 * In-memory store (one process) on `lru-cache`: each counter lives for its window (TTL) and
 * `maxKeys` bounds the memory. When full, an expired key among the `EVICTION_SCAN` least recent
 * goes first; without one, the least recent live key goes and that client starts over from zero
 * (the quota fails open), so size `maxKeys` above the active clients per window.
 */
export class MemoryStore implements RateLimitStore {
  /** How many of the least recent keys are examined for an expired one before a live one is evicted. */
  static readonly EVICTION_SCAN = 16

  readonly maxKeys: number
  readonly #entries: LRUCache<string, MemoryStoreEntry>
  readonly #clock: () => number
  readonly #onLiveEviction: ((key: string) => void) | undefined
  /** Default live-key eviction warning already emitted (once per store). */
  #warnedLiveEviction = false

  constructor(options: MemoryStoreOptions = {}) {
    const { clock = Date.now, maxKeys = 100_000, onLiveEviction } = options
    if (typeof clock !== 'function') throw new TypeError('rate-limit: MemoryStore "clock" must be a function')
    if (!Number.isInteger(maxKeys) || maxKeys < 1) {
      throw new TypeError(`rate-limit: MemoryStore "maxKeys" must be an integer >= 1 (received ${String(maxKeys)})`)
    }
    if (onLiveEviction !== undefined && typeof onLiveEviction !== 'function') {
      throw new TypeError('rate-limit: MemoryStore "onLiveEviction" must be a function')
    }
    this.#onLiveEviction = onLiveEviction
    this.#clock = clock
    this.maxKeys = maxKeys
    this.#entries = new LRUCache({
      max: maxKeys,
      ttlResolution: 0,
      perf: { now: () => this.#clock() },
      dispose: (entry, key, reason) => {
        if (reason === 'evict' && entry.expiresAt > this.#clock()) this.#reportLiveEviction(key)
      }
    })
  }

  /** Stored keys (includes expired ones not purged yet). */
  get size(): number {
    return this.#entries.size
  }

  /**
   * @param now - Current time already read by the caller from the **same** clock
   *   (`RateLimiter` passes it to avoid a second clock read); defaults to the store clock.
   */
  increment(key: string, ttlMs: number, now = this.#clock()): number {
    if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new TypeError(`rate-limit: MemoryStore ttl must be a finite number of milliseconds > 0 (received ${String(ttlMs)})`)
    }
    const entry = this.#entries.get(key)
    if (entry && entry.expiresAt > now) return ++entry.count
    if (!entry && this.#entries.size >= this.maxKeys) this.#dropExpired(now)
    this.#entries.set(key, { count: 1, expiresAt: now + ttlMs }, { ttl: ttlMs })
    return 1
  }

  /** @param now - See `increment`. */
  get(key: string, now = this.#clock()): number | undefined {
    const entry = this.#entries.peek(key)
    return entry && entry.expiresAt > now ? entry.count : undefined
  }

  reset(key: string): void {
    this.#entries.delete(key)
  }

  clear(): void {
    this.#entries.clear()
  }

  /** Deletes one expired key among the least recent, so `lru-cache` does not evict a live one. */
  #dropExpired(now: number): void {
    let examined = 0
    for (const key of this.#entries.rkeys()) {
      if (this.#entries.peek(key, { allowStale: true })!.expiresAt <= now) {
        this.#entries.delete(key)
        return
      }
      if (++examined >= MemoryStore.EVICTION_SCAN) return
    }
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
      `rate-limit: MemoryStore reached maxKeys (${this.maxKeys}) and evicted a live counter; that client's quota restarted. Increase maxKeys, keep ipv6Subnet enabled (default 56, or 64) instead of false, or use an external store.`,
      { code: 'ASTERFLOW_RATE_LIMIT_LIVE_EVICTION' }
    )
  }
}
