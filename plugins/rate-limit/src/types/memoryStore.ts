/** @file Internal types of `MemoryStore`. */

/** Internal `MemoryStore` entry (not part of the public API). */
export interface MemoryStoreEntry {
  /** Hits counted in the current window. */
  count: number
  /** Instant (ms) at which the entry expires. */
  expiresAt: number
}

/** Options of the `MemoryStore` (default in-memory store). */
export interface MemoryStoreOptions {
  /** Clock in ms (default `Date.now`). */
  clock?: () => number
  /** Minimum interval between sweeps of expired keys (ms, finite >= 0). Default 60 000. */
  sweepIntervalMs?: number
  /** Maximum entries examined per call during a sweep (integer >= 1). Default 1 000. */
  sweepBatchSize?: number
  /**
   * Maximum stored keys (integer >= 1). Default 100 000. When reached, an
   * expired one goes (if there is one among the oldest) or the oldest live one, whose
   * quota starts over from zero.
   */
  maxKeys?: number
  /**
   * Called on every eviction of a **live** key (a sign of a small `maxKeys` or
   * key rotation). Without it, a `process.emitWarning` is emitted once.
   */
  onLiveEviction?: (key: string) => void
}
