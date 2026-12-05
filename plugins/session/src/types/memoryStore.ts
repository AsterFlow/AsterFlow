/** Options of the `MemoryStore`. */
export interface MemoryStoreOptions {
  /**
   * Maximum number of sessions. When exceeded, the least recently written/touched one goes
   * (LRU). Default 10_000. Careful: routes that write a session without authentication (or
   * `saveUninitialized: true`) let a client without a cookie evict real sessions; size the
   * limit or use an external store.
   */
  maxEntries?: number
}
