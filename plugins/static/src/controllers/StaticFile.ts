import { promises as fs, type Stats } from 'node:fs'
import path from 'node:path'
import type { StaticFileHit, StaticFileOptions, StaticLookup } from '../types/file'
import { LRUCache } from 'lru-cache'
import type { ResolvedCacheOptions } from './StaticCache'

/** Codes that mean "there is no such file"; any other one (`EACCES`, `EMFILE`, `EIO`...) is a server fault. */
const MISSING: ReadonlySet<string | undefined> = new Set(['ENOENT', 'ENOTDIR', 'ELOOP', 'ENAMETOOLONG'])

/** Resolves a URL path to a file inside the root, never leaving it. */
export class StaticFile {
  readonly root: string
  #realRoot?: string
  /** Memoized `resolve()` results (opt-in cache, `ttl > 0`). */
  readonly #lookups?: LRUCache<string, Promise<StaticLookup>>
  /** Memoized `file()` results, misses included (negative cache of variant/index/extension probes). */
  readonly #files?: LRUCache<string, Promise<StaticFileHit | undefined>>

  /**
   * @param root - Served directory.
   * @param options - Resolution options.
   * @param cache - Opt-in memoization of lookups for `cache.ttl` ms (stat, realpath and misses).
   */
  constructor(root: string, readonly options: StaticFileOptions = {}, cache?: ResolvedCacheOptions) {
    this.root = path.resolve(root)
    if (cache && cache.ttl > 0 && cache.maxEntries > 0) {
      const options = { ttl: cache.ttl, max: cache.maxEntries }
      this.#lookups = new LRUCache(options)
      this.#files = new LRUCache(options)
    }
  }

  /**
   * Decoded segments (only once) of a relative URL path, or
   * `undefined` for invalid encoding, NUL, backslash or `..`.
   */
  static segments(rel: string): string[] | undefined {
    let decoded: string
    try {
      decoded = decodeURIComponent(rel)
    } catch {
      return undefined
    }
    if (decoded.includes('\0') || decoded.includes('\\')) return undefined
    const parts = decoded.split('/')
    if (parts.includes('..')) return undefined
    return parts.filter((part) => part !== '' && part !== '.')
  }

  /** `true` if `target` is the root or is inside it. */
  static contains(root: string, target: string): boolean {
    return target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep)
  }

  /** `undefined` when `operation` fails because the file does not exist; any other failure is rethrown. */
  static async missing<T>(operation: Promise<T>): Promise<T | undefined> {
    try {
      return await operation
    } catch (error) {
      if (MISSING.has((error as NodeJS.ErrnoException).code)) return undefined
      throw error
    }
  }

  /** `realpath` of the root, kept once found (`undefined` while it does not exist). */
  async realRoot(): Promise<string | undefined> {
    return this.#realRoot ??= await StaticFile.missing(fs.realpath(this.root))
  }

  /** Resolves a relative URL path (memoized when the cache is on). */
  resolve(rel: string): Promise<StaticLookup> {
    return StaticFile.#memo(this.#lookups, rel, () => this.lookup(rel))
  }

  /** `resolve()` again, without what was memoized: the file found at `target` was replaced or removed since. */
  refresh(rel: string, target: string): Promise<StaticLookup> {
    this.forget(target)
    this.#lookups?.delete(rel)
    return this.resolve(rel)
  }

  /** Drops the memoized `file(target)`. */
  forget(target: string): void {
    this.#files?.delete(target)
  }

  /** Memoized `load()`: the promise itself is kept, so concurrent callers share one load. A failure is not kept. */
  static #memo<V>(map: LRUCache<string, Promise<V>> | undefined, key: string, load: () => Promise<V>): Promise<V> {
    if (!map) return load()
    const hit = map.get(key)
    if (hit) return hit
    const value = load()
    map.set(key, value)
    value.catch(() => { if (map.get(key) === value) map.delete(key) })
    return value
  }

  /** Uncached resolution of `rel`. */
  protected async lookup(rel: string): Promise<StaticLookup> {
    const segments = StaticFile.segments(rel)
    if (!segments) return { type: 'bad' }
    if (this.options.dotfiles !== 'allow' && segments.some((part) => part.startsWith('.'))) {
      return this.options.dotfiles === 'deny' ? { type: 'forbidden' } : { type: 'miss', segments }
    }

    const target = path.resolve(this.root, ...segments)
    if (!StaticFile.contains(this.root, target)) return { type: 'bad' }
    const trailing = rel.endsWith('/')
    const stat = await StaticFile.stat(target)

    if (stat?.isDirectory()) {
      // Only redirects/serves a directory that really has an index.
      for (const name of this.options.index || []) {
        const found = await this.file(path.join(target, name))
        if (found) return trailing ? found : { type: 'directory', segments }
      }
      return { type: 'miss', segments }
    }
    if (stat?.isFile()) return trailing ? { type: 'miss', segments } : (await this.checked(target, stat)) ?? { type: 'miss', segments }

    const last = segments.at(-1)
    if (!stat && !trailing && last !== undefined && path.extname(last) === '') {
      for (const ext of this.options.extensions || []) {
        const found = await this.file(`${target}.${ext}`)
        if (found) return found
      }
    }
    return { type: 'miss', segments }
  }

  /** Regular file (following the symlink policy) or `undefined` (memoized when the cache is on). */
  file(target: string): Promise<StaticFileHit | undefined> {
    return StaticFile.#memo(this.#files, target, () => this.probe(target))
  }

  /** Uncached `file()`. */
  protected async probe(target: string): Promise<StaticFileHit | undefined> {
    const stat = await StaticFile.stat(target)
    return stat?.isFile() ? this.checked(target, stat) : undefined
  }

  /** Without `followSymlinks`, the real path must stay inside the real root. */
  private async checked(target: string, stat: Stats): Promise<StaticFileHit | undefined> {
    if (!this.options.followSymlinks) {
      const [root, real] = await Promise.all([this.realRoot(), StaticFile.missing(fs.realpath(target))])
      if (!root || !real || !StaticFile.contains(root, real)) return undefined
    }
    return { type: 'file', path: target, stat }
  }

  static stat(target: string): Promise<Stats | undefined> {
    return StaticFile.missing(fs.stat(target))
  }
}
