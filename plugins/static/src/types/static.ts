import type { Stats } from 'node:fs'
import type { AsterResponse } from '@asterflow/response'

/** Policy for hidden files (dotfiles). */
export type DotfilesPolicy = 'ignore' | 'deny' | 'allow'
/** Encoding of a precompressed variant. */
export type PrecompressedEncoding = 'br' | 'gzip'

/**
 * Opt-in in-memory cache. Lookups (stat, realpath, index/extension and
 * precompressed-variant probes, misses included) are memoized for `ttl` ms;
 * small file bodies are kept up to `maxBytes` in total and are revalidated
 * against the file's stat (inode, device, size, mtime) whenever the lookup
 * is refreshed. Changes on disk become visible after at most `ttl` ms.
 */
export interface StaticCacheOptions {
  /** Lifetime of a memoized lookup, in ms. Default `1000`. `0` disables lookup memoization. */
  ttl?: number
  /** Maximum memoized lookups (oldest evicted first). Default `1024`. */
  maxEntries?: number
  /** Total byte budget of cached bodies (least recently used evicted first). Default `4 MiB`. */
  maxBytes?: number
  /** Largest file whose body is cached, in bytes. Default `64 KiB`. */
  maxFileSize?: number
}

/** Configuration of the static plugin. An option left `undefined` keeps its default. */
export interface StaticConfig {
  /** Served directory (resolved with `path.resolve`). Required. */
  root: string
  /** URL prefix; default `/`. */
  prefix?: string
  /** Index files for directories; `false` turns it off. Default `['index.html']`. */
  index?: string[] | false
  /** Extensions tried when the path has no extension (e.g. `['html']`). */
  extensions?: string[] | false
  /** `ignore` (miss), `deny` (403) or `allow`. Default `ignore`. */
  dotfiles?: DotfilesPolicy
  /** Follows symlinks that leave the root. Default `false`. */
  followSymlinks?: boolean
  /**
   * `true`/`'weak'`: weak ETag (size + mtime). `'strong'`: strong ETag
   * (size + mtime + inode), needed for `If-Range`/`If-Match` with an
   * entity-tag. `false` turns it off. Default `true`.
   */
  etag?: boolean | 'weak' | 'strong'
  /** `Last-Modified` header. Default `true`. */
  lastModified?: boolean
  /** `max-age` in seconds (finite and `>= 0`). Default `0`. */
  maxAge?: number
  /** Adds `immutable` when `maxAge > 0`. */
  immutable?: boolean
  /** `false` does not set `Cache-Control`. Default `true`. */
  cacheControl?: boolean
  /** `Range` support (`Accept-Ranges: bytes`). Default `true`. */
  acceptRanges?: boolean
  /** Precompressed `.br`/`.gz` variants; `true` = `['br', 'gzip']`. */
  precompressed?: boolean | PrecompressedEncoding[]
  /** A miss goes on to the routes/404 (default). `false`: the plugin answers 404/405. */
  fallthrough?: boolean
  /** File served (200) for HTML navigations without a file, e.g. `'index.html'`. */
  spa?: string | false
  /** `Cache-Control` of the SPA fallback (never `immutable`). Default `'no-cache'`. */
  spaCacheControl?: string
  /** Called before sending each file. */
  setHeaders?: (response: AsterResponse, filePath: string, stat: Stats) => void
  /** In-memory lookup/body cache (see `StaticCacheOptions`); `true` = defaults. Default off. */
  cache?: boolean | StaticCacheOptions
  /** Extra `extension -> Content-Type` map. */
  mimeTypes?: Record<string, string>
}
