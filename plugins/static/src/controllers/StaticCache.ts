import type { Stats } from 'node:fs'
import type { StaticCacheOptions } from '../types/static'

/** `StaticCacheOptions` with every default applied. */
export type ResolvedCacheOptions = Required<StaticCacheOptions>

/** Defaults of the opt-in static cache. */
export const DEFAULT_CACHE: ResolvedCacheOptions = { ttl: 1000, maxEntries: 1024, maxBytes: 4 * 1024 * 1024, maxFileSize: 64 * 1024 }

/**
 * Normalizes the `cache` config: `undefined`/`false` -> `undefined` (off),
 * `true` -> defaults, object -> defaults merged with its finite, non-negative fields.
 */
export function resolveCacheOptions(cache: boolean | StaticCacheOptions | undefined): ResolvedCacheOptions | undefined {
  if (!cache) return undefined
  const options = cache === true ? {} : cache
  const pick = (key: keyof StaticCacheOptions): number => {
    const value = options[key]
    return value !== undefined && Number.isFinite(value) && value >= 0 ? value : DEFAULT_CACHE[key]
  }
  return { ttl: pick('ttl'), maxEntries: pick('maxEntries'), maxBytes: pick('maxBytes'), maxFileSize: pick('maxFileSize') }
}

/** Map whose entries expire `ttl` ms after insertion, bounded by entry count (oldest evicted first). */
export class TtlMap<K, V> {
  readonly #entries = new Map<K, { value: V, expires: number }>()

  constructor(readonly ttl: number, readonly maxEntries: number) {}

  /** Live value, or `undefined` when missing or expired (expired entries are dropped). */
  get(key: K): V | undefined {
    const entry = this.#entries.get(key)
    if (!entry) return undefined
    if (entry.expires > Date.now()) return entry.value
    this.#entries.delete(key)
    return undefined
  }

  set(key: K, value: V): void {
    this.#entries.delete(key)
    if (this.#entries.size >= this.maxEntries) {
      const oldest = this.#entries.keys().next()
      if (!oldest.done) this.#entries.delete(oldest.value)
    }
    if (this.maxEntries > 0) this.#entries.set(key, { value, expires: Date.now() + this.ttl })
  }

  delete(key: K): void {
    this.#entries.delete(key)
  }

  get size(): number {
    return this.#entries.size
  }
}

/** What a response body is read from: an open descriptor or a cached body. */
export type StaticSource = { fd: number, stat: Stats } | CachedBody

/** Cached body of a small file and the stat it was read with. */
export type CachedBody = { bytes: Uint8Array, blob: Blob, stat: Stats }

/**
 * Byte-bounded LRU of small file bodies. An entry is only returned while the
 * caller's stat (from a fresh or memoized lookup) still matches the one the
 * body was read with: inode, device, size and mtime.
 */
export class StaticBodyCache {
  readonly #entries = new Map<string, CachedBody>()
  #bytes = 0

  constructor(readonly maxBytes: number, readonly maxFileSize: number) {}

  /** Same file version: inode, device, size and mtime unchanged. */
  static sameVersion(a: Stats, b: Stats): boolean {
    return a.ino === b.ino && a.dev === b.dev && a.size === b.size && a.mtimeMs === b.mtimeMs
  }

  /** `true` if a body of `size` bytes may be cached. */
  accepts(size: number): boolean {
    return size <= this.maxFileSize && size <= this.maxBytes
  }

  get(path: string, stat: Stats): CachedBody | undefined {
    const entry = this.#entries.get(path)
    if (!entry) return undefined
    this.#remove(path, entry)
    if (!StaticBodyCache.sameVersion(entry.stat, stat)) return undefined
    // Re-inserted: Map order is the LRU order.
    this.#entries.set(path, entry)
    this.#bytes += entry.bytes.length
    return entry
  }

  set(path: string, entry: CachedBody): void {
    const previous = this.#entries.get(path)
    if (previous) this.#remove(path, previous)
    if (!this.accepts(entry.bytes.length)) return
    for (const [key, old] of this.#entries) {
      if (this.#bytes + entry.bytes.length <= this.maxBytes) break
      this.#remove(key, old)
    }
    this.#entries.set(path, entry)
    this.#bytes += entry.bytes.length
  }

  /** Bytes currently held. */
  get bytes(): number {
    return this.#bytes
  }

  #remove(path: string, entry: CachedBody): void {
    this.#entries.delete(path)
    this.#bytes -= entry.bytes.length
  }
}
