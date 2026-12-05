import { LRUCache } from 'lru-cache'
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

/** What a response body is read from: an open descriptor or a cached body. */
export type StaticSource = { fd: number, stat: Stats } | CachedBody

/** Cached body of a small file and the stat it was read with. */
export type CachedBody = { bytes: Uint8Array, blob: Blob, stat: Stats }

/** Small-file body cache (`lru-cache`, bounded by bytes); `get` drops a body whose file changed since it was read. */
export function bodyCache({ maxBytes, maxFileSize }: ResolvedCacheOptions): LRUCache<string, CachedBody> | undefined {
  if (maxBytes <= 0 || maxFileSize <= 0) return undefined
  return new LRUCache<string, CachedBody>({ maxSize: maxBytes, maxEntrySize: Math.min(maxFileSize, maxBytes), sizeCalculation: (entry) => Math.max(entry.bytes.length, 1) })
}

/** Same file version: inode, device, size and mtime unchanged. */
export function sameVersion(a: Stats, b: Stats): boolean {
  return a.ino === b.ino && a.dev === b.dev && a.size === b.size && a.mtimeMs === b.mtimeMs
}
