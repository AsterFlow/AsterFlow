import { SessionError } from './SessionError'
import type { Entry, MemoryStoreOptions } from '../types/memoryStore'
import type { SessionData, SessionRecord, SessionSetOptions, SessionStore } from '../types/session'

/**
 * Bounded in-memory store (TTL + `maxEntries`, LRU). A single process only: for
 * several processes/instances use a shared store (Redis etc.).
 * Values are copied with `structuredClone` on the way in and out.
 */
export class MemoryStore<D extends object = SessionData> implements SessionStore<D> {
  readonly maxEntries: number
  readonly #entries = new Map<string, Entry<D>>()
  readonly #timer: ReturnType<typeof setInterval> | undefined

  constructor({ maxEntries = 10_000, cleanupInterval = 60_000 }: MemoryStoreOptions = {}) {
    if (!Number.isSafeInteger(maxEntries) || maxEntries <= 0) {
      throw new SessionError(`Invalid maxEntries: ${String(maxEntries)} (positive integer)`, 'INVALID_OPTION')
    }
    if (!Number.isFinite(cleanupInterval) || cleanupInterval < 0) {
      throw new SessionError(`Invalid cleanupInterval: ${String(cleanupInterval)} (finite, >= 0)`, 'INVALID_OPTION')
    }
    this.maxEntries = maxEntries
    if (cleanupInterval > 0) {
      this.#timer = setInterval(() => this.sweep(), cleanupInterval)
      // Does not keep the process alive.
      this.#timer.unref?.()
    }
  }

  get size(): number {
    return this.#entries.size
  }

  /** Sweep timer (`undefined` if disabled). */
  get timer(): ReturnType<typeof setInterval> | undefined {
    return this.#timer
  }

  get(id: string): Promise<SessionRecord<D> | undefined> {
    const entry = this.#live(id)
    return Promise.resolve(entry && structuredClone(entry.record))
  }

  set(id: string, record: SessionRecord<D>, ttl: number, { create }: SessionSetOptions): Promise<boolean> {
    if (!create && !this.#live(id)) return Promise.resolve(false)
    this.#put(id, structuredClone(record), ttl)
    return Promise.resolve(true)
  }

  touch(id: string, record: SessionRecord<D>, ttl: number): Promise<boolean> {
    const entry = this.#live(id)
    if (entry) this.#put(id, { ...entry.record, expiresAt: record.expiresAt }, ttl)
    return Promise.resolve(entry !== undefined)
  }

  destroy(id: string): Promise<void> {
    this.#entries.delete(id)
    return Promise.resolve()
  }

  /** Removes the expired entries; returns how many went. */
  sweep(): number {
    const now = Date.now()
    let removed = 0
    for (const [id, entry] of this.#entries) {
      if (entry.until <= now) {
        this.#entries.delete(id)
        removed++
      }
    }
    return removed
  }

  clear(): void {
    this.#entries.clear()
  }

  close(): void {
    clearInterval(this.#timer)
  }

  /** Entry within its TTL; an expired one is removed. */
  #live(id: string): Entry<D> | undefined {
    const entry = this.#entries.get(id)
    if (!entry || entry.until > Date.now()) return entry
    this.#entries.delete(id)
    return undefined
  }

  /** Reinserts at the end (most recent); when full, sweeps expired ones and then evicts the oldest. */
  #put(id: string, record: SessionRecord<D>, ttl: number): void {
    this.#entries.delete(id)
    this.#entries.set(id, { record, until: Date.now() + ttl * 1000 })
    if (this.#entries.size > this.maxEntries) this.sweep()
    while (this.#entries.size > this.maxEntries) {
      this.#entries.delete(this.#entries.keys().next().value!)
    }
  }
}
