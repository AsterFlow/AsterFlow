import { close, createReadStream, fstat, open, read, type Stats } from 'node:fs'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { assertKnownOptions, mergeDefined } from '@asterflow/plugin'
import { HttpErrorBody, type AsterResponse } from '@asterflow/response'
import type { LRUCache } from 'lru-cache'
import mime from 'mime-types'
import Negotiator from 'negotiator'
import type { RequestHeaders } from '../types/conditional'
import type { ByteRange } from '../types/range'
import type { OpenedFile, Served, ServedVariant, StaticPrepareOptions, StaticRequest, StaticSendOptions } from '../types/server'
import type { PrecompressedEncoding, StaticConfig } from '../types/static'
import { bodyCache, resolveCacheOptions, sameVersion, type CachedBody, type StaticSource } from './StaticCache'
import { DEFAULT_CONFIG } from './StaticConfig'
import { StaticConditional } from './StaticConditional'
import { StaticError } from './StaticError'
import { StaticFile } from './StaticFile'
import { StaticRange } from './StaticRange'

const OPTION_NAMES: readonly (keyof StaticConfig)[] = [
  'root', 'prefix', 'index', 'extensions', 'dotfiles', 'followSymlinks', 'etag', 'lastModified', 'maxAge', 'immutable', 'cacheControl',
  'acceptRanges', 'precompressed', 'fallthrough', 'spa', 'spaCacheControl', 'setHeaders', 'cache', 'mimeTypes'
]
/** RFC 9110 §12.4.2 qvalue: a member with another `q` is dropped, which `negotiator` does not do. */
const QVALUE = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/

/** `Accept-Encoding` for `negotiator`: `x-gzip` is `gzip` (RFC 9110 §8.4.1.3) and members with an invalid q are dropped. */
function accepted(header: string): string {
  return header.split(',').filter((member) => {
    const q = /;\s*q\s*=([^;]*)/i.exec(member)?.[1]?.trim()
    return q === undefined || QVALUE.test(q)
  }).join(',').replace(/\bx-gzip\b/gi, 'gzip')
}

/** `negotiator` 1.x takes `{ preferred }` (server order breaks q ties); `@types/negotiator` misses it. */
type Negotiated = { encodings(available: readonly string[], options: { preferred: readonly string[] }): string[] }

/** Names other static file servers use. */
const ALIASES: Readonly<Record<string, keyof StaticConfig>> = { dir: 'root', directory: 'root' }

/** `/` char code. */
const SLASH = 0x2F

/** Orchestrates the response of a static file: resolution, validators, Range and variants. */
export class StaticServer {
  static readonly #servers = new WeakMap<object, StaticServer>()
  /** File suffix of each precompressed variant. */
  static readonly EXTENSION: Readonly<Record<PrecompressedEncoding, string>> = { br: '.br', gzip: '.gz' }
  // Numeric descriptors (not `FileHandle`): the `ReadStream` with `autoClose` owns the fd.
  static readonly #openFd = promisify(open)
  static readonly #fstatFd = promisify(fstat)
  static readonly #closeFd = promisify(close)
  static readonly #readFd = promisify(read)

  readonly config: StaticConfig
  readonly prefix: string
  readonly files: StaticFile
  readonly encodings: PrecompressedEncoding[]
  /** Small-file body cache (opt-in `cache`), `undefined` when off. */
  readonly bodies?: LRUCache<string, CachedBody>

  constructor(config: StaticConfig) {
    if (!config.root) throw new StaticError('@asterflow/static: `root` is required', 'ROOT_REQUIRED')
    assertKnownOptions('@asterflow/static', config, OPTION_NAMES, ALIASES)
    this.config = mergeDefined({ ...DEFAULT_CONFIG, root: config.root }, config)
    const { maxAge } = this.config
    if (maxAge !== undefined && !(Number.isFinite(maxAge) && maxAge >= 0)) {
      throw new StaticError(`@asterflow/static: \`maxAge\` must be a finite number >= 0 (got ${maxAge})`, 'INVALID_MAX_AGE')
    }
    const spa: unknown = this.config.spa
    if (spa !== false && (typeof spa !== 'string' || spa === '')) {
      throw new StaticError(`@asterflow/static: \`spa\` must be a file name such as 'index.html', or false (got ${String(spa)})`, 'INVALID_SPA')
    }
    this.prefix = StaticServer.normalizePrefix(this.config.prefix)
    const cache = resolveCacheOptions(this.config.cache)
    this.files = new StaticFile(this.config.root, this.config, cache)
    if (cache) this.bodies = bodyCache(cache)
    const pre = this.config.precompressed
    this.encodings = pre === true ? ['br', 'gzip'] : pre || []
  }

  /** One server per config object (the plugin context), created once. */
  static for(config: StaticConfig): StaticServer {
    let server = StaticServer.#servers.get(config)
    if (!server) StaticServer.#servers.set(config, server = new StaticServer(config))
    return server
  }

  /**
   * Configurations that are valid but serve less than they say, checked at `listen()`.
   *
   * @returns One message per problem, empty when there is none.
   */
  async warnings(): Promise<string[]> {
    const { spa, fallthrough } = this.config
    const found: string[] = []
    const root = await this.files.realRoot()
    if (root === undefined) found.push('Static root does not exist; every request will miss until it does')
    else if (!(await stat(root)).isDirectory()) found.push('Static root is not a directory; every request will miss')
    else if (spa && (await this.files.resolve(`/${spa}`)).type !== 'file') found.push(`Static \`spa\` file "${spa}" does not exist in the root; navigations will miss until it does`)
    if (!fallthrough && this.prefix === '') found.push('Static `fallthrough: false` with prefix `/`: requests that match no route get the static 404/405')
    return found
  }

  /** `/assets/` -> `/assets`; `/` and empty -> `''`. */
  static normalizePrefix(prefix = '/'): string {
    const trimmed = prefix.replace(/\/+$/, '')
    return trimmed === '' ? '' : trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  }

  /**
   * Whether `pathname` is under the prefix. The plugin hook checks it before `handle()`,
   * so a request outside the prefix allocates no `Promise`.
   */
  owns(pathname: string): boolean {
    const { prefix } = this
    return pathname.startsWith(prefix) && (pathname.length === prefix.length || pathname.charCodeAt(prefix.length) === SLASH)
  }

  /**
   * File response, or `undefined` to go on to the routes/404. `routed`:
   * an app route matched the request; then, even with `fallthrough: false`,
   * the plugin does not answer 404/405/400/403, nor the directory 301 redirect,
   * nor the SPA fallback, and lets the route answer (an existing file still
   * beats the route with the same path).
   */
  async handle<R extends AsterResponse>(request: StaticRequest, response: R, routed = false): Promise<R | undefined> {
    // From the raw target (not `request.url`, which collapses `//` and cuts at `;`).
    const pathname = request.getPath()
    const query = request.getSearch()
    if (!this.owns(pathname)) return undefined
    const fallthrough = this.config.fallthrough || routed

    const method = request.getMethod().toUpperCase()
    if (method !== 'GET' && method !== 'HEAD') {
      if (fallthrough) return undefined
      response.status(405).setHeader('Allow', 'GET, HEAD')
        .send(HttpErrorBody.create(405, 'METHOD_NOT_ALLOWED', `Method ${method} is not allowed for static files`))
      return response
    }

    const headers: RequestHeaders = request.getHeaders()
    const rel = pathname.slice(this.prefix.length)
    let lookup = await this.files.resolve(rel)
    let fallback = false

    // Matched route: a denied directory/dotfile does not override the route (only an existing file wins).
    if (routed && (lookup.type === 'directory' || lookup.type === 'forbidden')) return undefined
    if (lookup.type === 'directory') {
      // Location built from the normalized segments: `//host` never becomes a protocol-relative URL.
      const location = `${[this.prefix, ...lookup.segments.map(encodeURIComponent)].join('/')}/`
      response.status(301).setHeader('Location', `${location}${query}`).send(`Redirecting to ${location}`)
      return response
    }
    if (lookup.type === 'forbidden') {
      response.status(403).send(HttpErrorBody.create(403, 'FILE_FORBIDDEN', 'Access to this file is forbidden'))
      return response
    }
    if (lookup.type === 'miss' && !routed && this.isSpaNavigation(lookup.segments, headers)) {
      lookup = await this.files.resolve(`/${this.config.spa}`)
      fallback = true
    }
    if (lookup.type === 'bad') {
      if (fallthrough) return undefined
      response.status(400).send(HttpErrorBody.create(400, 'BAD_PATH', 'Malformed static file path'))
      return response
    }
    if (lookup.type === 'file') {
      const options = { method, headers, fallback }
      let sent = await this.send(lookup, response, options)
      if (!sent) {
        // Replaced or removed since it was looked up (by a memoized lookup, up to `ttl` ago): one fresh look.
        const fresh = await this.files.refresh(fallback ? `/${this.config.spa}` : rel, lookup.path)
        if (fresh.type === 'file') sent = await this.send(fresh, response, options)
      }
      if (sent) return sent
    }
    if (fallthrough) return undefined
    response.status(404).send(HttpErrorBody.create(404, 'FILE_NOT_FOUND', `Unable to find file: ${pathname}`))
    return response
  }

  /** `Content-Type` of an extension through `mime-types` (with the charset of textual types); `extra` wins. */
  static contentType(extension: string, extra: Readonly<Record<string, string>> = {}): string {
    const key = extension.replace(/^\./, '').toLowerCase()
    const type = Object.hasOwn(extra, key) ? extra[key]! : mime.lookup(key) || 'application/octet-stream'
    return mime.contentType(type) || type
  }

  /** SPA: asks for HTML, last segment without an extension and no dotfile segment. */
  protected isSpaNavigation(segments: string[], headers: RequestHeaders): boolean {
    if (!this.config.spa || !(headers.accept ?? '').includes('text/html')) return false
    return !segments.some((part) => part.startsWith('.')) && path.extname(segments.at(-1) ?? '') === ''
  }

  /** Existing precompressed variant the client likes best (the server order breaks ties). */
  protected async variant(file: Served, headers: RequestHeaders): Promise<ServedVariant> {
    if (this.encodings.length === 0) return { file }
    const header = headers['accept-encoding']
    if (!header) return { file }
    // `identity` last: a coding the client likes less than identity is never chosen.
    const available = [...this.encodings, 'identity']
    const ranked = (new Negotiator({ headers: { 'accept-encoding': accepted(header) } }) as Negotiated).encodings(available, { preferred: available })
    for (const encoding of ranked.slice(0, ranked.indexOf('identity') >>> 0) as PrecompressedEncoding[]) {
      const found = await this.files.file(file.path + StaticServer.EXTENSION[encoding])
      if (found) return { file: found, encoding }
    }
    return { file }
  }

  /**
   * Opens the file and checks (fstat) that it is the same inode verified during
   * resolution: the open descriptor is the one that goes in the body, so swapping the
   * symlink/file after `realpath` does not change what is served.
   * `undefined` if the file disappeared or was swapped.
   */
  protected async open(file: Served): Promise<OpenedFile | undefined> {
    const fd = await StaticFile.missing(StaticServer.#openFd(file.path, 'r'))
    if (fd === undefined) return undefined
    return this.owning(fd, async () => {
      const stat = await StaticServer.#fstatFd(fd)
      if (stat.isFile() && stat.ino === file.stat.ino && stat.dev === file.stat.dev) return { fd, stat }
      await StaticServer.#closeFd(fd)
      return undefined
    })
  }

  /** Runs `work`, closing `fd` when it fails. */
  protected async owning<T>(fd: number, work: () => T | Promise<T>): Promise<T> {
    try {
      return await work()
    } catch (error) {
      await StaticServer.#closeFd(fd)
      throw error
    }
  }

  /**
   * Cached body when the cache is on and the version matches; otherwise opens the
   * file (same TOCTOU check as `open()`) and, if small enough, reads it whole from
   * that descriptor into the cache. `undefined` if the file disappeared or was swapped.
   */
  protected async source(file: Served): Promise<StaticSource | undefined> {
    const { bodies } = this
    const cached = bodies?.get(file.path)
    if (cached && sameVersion(cached.stat, file.stat)) return cached
    if (cached) bodies!.delete(file.path)
    const opened = await this.open(file)
    if (!opened || !bodies || opened.stat.size > bodies.maxEntrySize) return opened
    const bytes = await this.owning(opened.fd, () => this.readWhole(opened.fd, opened.stat))
    if (!bytes) return opened
    await StaticServer.#closeFd(opened.fd)
    const entry = { stat: opened.stat, bytes, blob: new Blob([bytes]) }
    bodies.set(file.path, entry)
    return entry
  }

  /** Whole file read from `fd` (positional), or `undefined` if its size changed meanwhile. */
  protected async readWhole(fd: number, stat: Stats): Promise<Uint8Array | undefined> {
    const buffer = new Uint8Array(stat.size)
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await StaticServer.#readFd(fd, buffer, offset, buffer.length - offset, offset)
      if (bytesRead === 0) return undefined
      offset += bytesRead
    }
    return buffer
  }

  /** Sends `original` (or a variant); `undefined` if the file disappeared between resolution and opening. */
  protected async send<R extends AsterResponse>(original: Served, response: R, options: StaticSendOptions): Promise<R | undefined> {
    const variant = await this.variant(original, options.headers)
    let { encoding } = variant
    // GET and HEAD open the file before the validators: size, ETag and body come from the same descriptor.
    let source = await this.source(variant.file)
    // Variant disappeared/changed between variant() and open(): falls back to the original uncompressed file.
    if (!source && encoding) {
      this.files.forget(variant.file.path)
      encoding = undefined
      source = await this.source(original)
    }
    if (!source) return undefined

    const contentType = StaticServer.contentType(path.extname(original.path), this.config.mimeTypes)
    const { stat } = source
    const filePath = encoding ? variant.file.path : original.path
    const prepare = () => this.prepare(response, { filePath, stat, encoding, ...options })
    if (!('fd' in source)) {
      const range = prepare()
      if (range) response.stream(this.slice(source, range, options.method), { contentType, length: range.end - range.start + 1 })
      return response
    }

    const { fd } = source
    // `setHeaders` is user code: the descriptor is closed when it throws.
    const range = await this.owning(fd, prepare)
    const empty = !range || range.end < range.start || options.method === 'HEAD'
    if (empty) await StaticServer.#closeFd(fd)
    if (range) {
      // Read through the descriptor that was checked, not `Bun.file(path)`, which would open the path again.
      // HEAD: same headers as the GET (`length` is explicit), without opening a stream.
      const body = empty ? new Blob([]) : createReadStream('', { fd, ...range, autoClose: true })
      response.stream(body, { contentType, length: range.end - range.start + 1 })
    }
    return response
  }

  /**
   * Status and headers of the response. Returns the (inclusive) bytes to send, or
   * `undefined` when the response is already complete (304, 412 or 416).
   */
  protected prepare(response: AsterResponse, { filePath, stat, encoding, headers, fallback }: StaticPrepareOptions): ByteRange | undefined {
    const { config } = this
    const etag = config.etag ? StaticConditional.etag(stat, encoding ? `-${encoding}` : '', config.etag === 'strong') : undefined
    const validators = { etag, mtime: config.lastModified ? stat.mtime : undefined }

    if (this.encodings.length > 0) {
      const vary = response.getHeader('Vary')
      response.setHeader('Vary', vary ? `${vary}, Accept-Encoding` : 'Accept-Encoding')
    }
    if (etag) response.setHeader('ETag', etag)
    if (config.cacheControl) response.setHeader('Cache-Control', this.cacheControl(fallback))
    // Before the 412/304: a 304 carries the same Cache-Control/Expires/Vary/CORS as the 200 (RFC 9110 §15.4.5).
    config.setHeaders?.(response, filePath, stat)

    if (StaticConditional.preconditionFailed(headers, validators)) {
      response.status(412).send(HttpErrorBody.create(412, 'PRECONDITION_FAILED', 'Precondition failed'))
      return undefined
    }
    if (StaticConditional.isFresh(headers, validators)) {
      // A 304 only carries the cache metadata (§15.4.5): the core serializes a null body without Content-Type/Length.
      response.notModified()
      return undefined
    }

    if (encoding) response.setHeader('Content-Encoding', encoding)
    if (config.acceptRanges) response.setHeader('Accept-Ranges', 'bytes')
    if (config.lastModified) response.setHeader('Last-Modified', stat.mtime.toUTCString())

    const range = config.acceptRanges && StaticConditional.ifRangeMatches(headers['if-range'], validators)
      ? StaticRange.parse(headers.range, stat.size)
      : { type: 'none' as const }

    if (range.type === 'unsatisfiable') {
      response.status(416).setHeader('Content-Range', StaticRange.contentRange(stat.size))
        .send(HttpErrorBody.create(416, 'RANGE_NOT_SATISFIABLE', 'Requested range not satisfiable'))
      return undefined
    }
    if (range.type === 'none') {
      response.status(200)
      return { start: 0, end: stat.size - 1 }
    }
    response.status(206).setHeader('Content-Range', StaticRange.contentRange(stat.size, range))
    return { start: range.start, end: range.end }
  }

  /** `Cache-Control`: the SPA fallback uses `spaCacheControl` (the HTML shell is never `immutable`). */
  protected cacheControl(fallback = false): string {
    if (fallback) return this.config.spaCacheControl ?? 'no-cache'
    const maxAge = Math.floor(this.config.maxAge ?? 0)
    return `public, max-age=${maxAge}${this.config.immutable && maxAge > 0 ? ', immutable' : ''}`
  }

  /** Bytes `[start, end]` of a cached body; empty on HEAD and for an empty file. */
  protected slice(cached: CachedBody, { start, end }: ByteRange, method: string): Blob {
    if (end < start || method === 'HEAD') return new Blob([])
    return start === 0 && end === cached.bytes.length - 1 ? cached.blob : new Blob([cached.bytes.subarray(start, end + 1)])
  }
}
