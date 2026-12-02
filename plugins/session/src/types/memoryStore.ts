import type { SessionRecord } from './session'

/** Options of the `MemoryStore`. */
export interface MemoryStoreOptions {
  /**
   * Maximum number of sessions. When exceeded, the expired ones go first and then the least
   * recently written/touched one (LRU). Default 10_000. Careful: routes that write a
   * session without authentication (or `saveUninitialized: true`) let a client without a
   * cookie evict real sessions; size the limit or use an external store.
   */
  maxEntries?: number
  /** Interval (ms) of the expired-entry sweep. Default 60_000; `0` disables it. */
  cleanupInterval?: number
}

/**
 * Internal `MemoryStore` entry: the record and the instant (Unix ms) at which it expires.
 * @internal
 */
export interface Entry<D extends object> {
  /** Stored session record. */
  record: SessionRecord<D>
  /** Expiration instant (Unix ms). */
  until: number
}
