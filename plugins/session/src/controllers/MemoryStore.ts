import { LRUCache } from 'lru-cache'
import { SessionError } from './SessionError'
import type { MemoryStoreOptions } from '../types/memoryStore'
import type { SessionData, SessionRecord, SessionSetOptions, SessionStore } from '../types/session'

/**
 * Bounded in-memory store on `lru-cache` (TTL + `maxEntries`, LRU). A single process only:
 * for several processes/instances use a shared store (Redis etc.).
 * Values are copied with `structuredClone` on the way in and out.
 */
export class MemoryStore<D extends object = SessionData> implements SessionStore<D> {
  readonly maxEntries: number
  readonly #entries: LRUCache<string, SessionRecord<D>>

  constructor({ maxEntries = 10_000 }: MemoryStoreOptions = {}) {
    if (!Number.isSafeInteger(maxEntries) || maxEntries <= 0) {
      throw new SessionError(`Invalid maxEntries: ${String(maxEntries)} (positive integer)`, 'INVALID_OPTION')
    }
    this.maxEntries = maxEntries
    this.#entries = new LRUCache({ max: maxEntries, ttlResolution: 0, perf: { now: () => Date.now() } })
  }

  /** Stored sessions (expired ones not purged yet included). */
  get size(): number {
    return this.#entries.size
  }

  get(id: string): Promise<SessionRecord<D> | undefined> {
    const record = this.#entries.get(id)
    return Promise.resolve(record && structuredClone(record))
  }

  set(id: string, record: SessionRecord<D>, ttl: number, { create }: SessionSetOptions): Promise<boolean> {
    if (!create && !this.#entries.has(id)) return Promise.resolve(false)
    // Full: expired sessions go before a live one is evicted.
    if (this.#entries.size >= this.maxEntries && !this.#entries.has(id)) this.#entries.purgeStale()
    this.#entries.set(id, structuredClone(record), { ttl: ttl * 1000 })
    return Promise.resolve(true)
  }

  touch(id: string, record: SessionRecord<D>, ttl: number): Promise<boolean> {
    const entry = this.#entries.get(id)
    if (entry) this.#entries.set(id, { ...entry, expiresAt: record.expiresAt }, { ttl: ttl * 1000 })
    return Promise.resolve(entry !== undefined)
  }

  destroy(id: string): Promise<void> {
    this.#entries.delete(id)
    return Promise.resolve()
  }

  /** Removes the expired entries now (they are also dropped on read and when the store is full). */
  sweep(): void {
    this.#entries.purgeStale()
  }

  clear(): void {
    this.#entries.clear()
  }
}
