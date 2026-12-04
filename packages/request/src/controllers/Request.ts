import type { BodySettings, DrainOptions } from '../types/bodyLimit'
import type { Runtime } from '../types/runtime'
import { Analyze } from 'url-ast'
import type { BaseBodyOptions, BodyState, RequestUrl, GetBodyOptions, GetBodyStreamOptions, GetOriginOptions, RequestAbstract, RequestConstructor, RequestLocals, RequestType } from '../types/request'
import { BodyTooLargeError } from './BodyReadError'
import { BodyLimit, checkBodySetting, DEFAULT_MAX_BODY_BYTES } from '../utils/BodyLimit'
import { HeaderMap } from '../utils/headers'
import { DisconnectSignal } from '../utils/DisconnectSignal'
import { ForwardedHeader } from '../utils/Forwarded'

export class AsterRequest<
  const Drive extends Runtime = Runtime.Node,
  const Extension extends Record<string, unknown> = {}
> implements RequestAbstract, BodySettings {
  raw: RequestType[Drive]
  #url: RequestUrl | undefined = undefined
  /**
   * Parsed URL: a plain analyzer, or one bound to the matched route template (see `Match` of `@asterflow/router`).
   * Built lazily from `getPathname()` on first read, so requests that never read it skip the parse.
   */
  get url(): RequestUrl {
    this.#url ??= new Analyze(this.getPathname(), { mode: 'url' })
    return this.#url
  }
  set url(value: RequestUrl) { this.#url = value }
  #base!: RequestAbstract
  /** The runtime implementation. Replacing the base drops the header and target caches. */
  private get base(): RequestAbstract { return this.#base }
  private set base(value: RequestAbstract) {
    this.#base = value
    this.#headers = undefined
    this.#rawHeaders = undefined
    this.#target = undefined
    this.#path = undefined
  }
  /** Per-request storage, shared by hooks, middlewares and handler (see `RequestLocals`). */
  readonly locals: RequestLocals = {}
  /**
   * Body limit in bytes (`AsterFlowOptions.maxBodyBytes`, set by the adapter): above it
   * `getBody()` and `getBodyStream()` fail with `BodyTooLargeError`. `undefined`:
   * `DEFAULT_MAX_BODY_BYTES` (1 MiB); `Infinity`: no limit.
   */
  maxBodyBytes: number | undefined = undefined
  /** Longest time (ms) `getBody()` waits for the body. `undefined`: 30 s; `Infinity`: no deadline. */
  bodyTimeoutMs: number | undefined = undefined
  /**
   * Bytes of an upload over the limit still read and discarded before it is cut
   * (`AsterFlowOptions.body.drainCap`). `undefined`: 64 KiB on Node, Express and
   * Fastify; 0 on Bun.
   */
  drainCap: number | undefined = undefined
  /** Longest time (ms) of that discarding (`AsterFlowOptions.body.drainTimeoutMs`). `undefined`: 1 s. */
  drainTimeoutMs: number | undefined = undefined
  /** Default of `getOrigin({ trustProxy })` (`AsterFlowOptions.trustProxy`, set by the adapter). */
  trustProxy: boolean | undefined = undefined
  /** `'unread'` until the first read; `'streamed'` after a non-null `getBodyStream()`. */
  bodyState: BodyState = 'unread'
  private bodyRead = false
  private bodyValue: unknown = undefined
  private searchParams: URLSearchParams | undefined = undefined
  private abortSignal: AbortSignal | undefined = undefined
  /** Memoized `base.getPathname()` (the request target does not change). */
  #target: string | undefined = undefined
  /** Memoized `getPath()`. */
  #path: string | undefined = undefined

  constructor(request: RequestType[Drive], base: RequestAbstract) {
    this.raw = request
    this.base = base
  }

  /**
   * Parsed body (see `BodyParser` for the value of each `Content-Type`), memoized: every
   * call returns the same value without reading again.
   *
   * `options.maxBytes` is a lower limit for this call only. A `Content-Length` above it
   * rejects without reading; a chunked body is read under the app limit, so the rejection
   * does not affect other callers. Only with `maxBodyBytes: Infinity` the read itself stops
   * at `maxBytes`, to keep the memory bounded, and then every later `getBody()` rejects too.
   *
   * @throws {TypeError} When `maxBytes` is not a number from 0 or `Infinity`.
   * @throws {BodyTooLargeError} Above the limit (`perCall: true` when it was `maxBytes`).
   * @throws {InvalidBodyError} For malformed JSON.
   * @throws {BodyTimeoutError} When the body takes longer than `bodyTimeoutMs`.
   * @throws {BodyAbortedError} When the connection ends before the body does.
   */
  getBody(options?: GetBodyOptions & BaseBodyOptions): Promise<unknown> | unknown {
    // `limit` (the `RequestAbstract` form, when this request is used as a base) counts as `maxBytes`.
    const maxBytes = checkBodySetting('maxBytes', options?.maxBytes ?? options?.limit)
    const appLimit = this.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
    if (maxBytes === undefined || maxBytes >= appLimit) return this.readBody()
    try {
      BodyLimit.checkDeclared(this.getHeaders()['content-length'], maxBytes, { perCall: true })
    } catch (err) {
      return Promise.reject(err)
    }
    const check = (body: unknown): unknown => {
      const size = this.base.getBodySize?.()
      if (size !== undefined && size > maxBytes) throw new BodyTooLargeError(maxBytes, { perCall: true })
      return body
    }
    const value = this.readBody(appLimit === Infinity ? { limit: maxBytes } : undefined)
    return value instanceof Promise ? value.then(check) : check(value)
  }

  /** Memoized read used by `getBody()`. A synchronous error of the base is not memoized. */
  private readBody(options?: BaseBodyOptions): Promise<unknown> | unknown {
    if (this.bodyRead) return this.bodyValue
    if (this.bodyState === 'unread') this.bodyState = 'reading'
    let value: unknown
    try {
      value = options ? this.base.getBody(options) : this.base.getBody()
    } catch (err) {
      this.bodyState = 'unread'
      throw err
    }
    if (options && value instanceof Promise) value = value.catch((err: unknown) => {
      throw BodyTooLargeError.is(err) ? new BodyTooLargeError(err.limit, { perCall: true }) : err
    })
    this.bodyRead = true
    this.bodyValue = value
    const settle = () => {
      if (this.bodyState === 'reading') this.bodyState = 'read'
    }
    if (value instanceof Promise) value.then(settle, settle)
    else settle()
    return value
  }
  #headers: Record<string, string> | undefined = undefined
  #rawHeaders: Array<[string, string]> | undefined = undefined

  /**
   * Headers with lowercase names; repeated values are joined with `', '` (use
   * `getHeaderAll()` for the separate values). The same object is returned on every
   * call: treat it as read-only.
   */
  getHeaders(): Record<string, string> {
    this.#headers ??= this.base.getHeaders()
    return this.#headers
  }
  /**
   * Value of one header (name matched case-insensitively), or `undefined`. Reads
   * the same map as `getHeaders()` (repeated values joined with `', '`).
   */
  getHeader(name: string): string | undefined {
    return this.getHeaders()[name.toLowerCase()]
  }
  /**
   * Header lines as received (`[lowercase name, value]`), without joining
   * duplicates, when the adapter has access to them (Node, Express, Fastify).
   * Bun/Fetch: the Fetch API already joined the duplicates, so it becomes one pair per
   * name from `getHeaders()`. Cached after the first call.
   */
  getRawHeaders(): Array<[string, string]> {
    this.#rawHeaders ??= this.base.getRawHeaders?.() ?? Object.entries(this.getHeaders())
    return this.#rawHeaders
  }
  /**
   * Every value of `name`, one per received line (Node, Express,
   * Fastify). Bun/Fetch join repeated lines (standard Fetch with `', '`,
   * which breaks `Cookie`: RFC 6265bis §4.2.1 requires `'; '`): for
   * `cookie`, the joined value is split again by the heuristic of
   * `HeaderMap.splitMergedCookie`; other names come back as a single value.
   * Uses the `getRawHeaders()` cache.
   */
  getHeaderAll(name: string): string[] {
    const lower = name.toLowerCase()
    const values = this.getRawHeaders().filter(([key]) => key === lower).map(([, value]) => value)
    if (this.base.getRawHeaders || lower !== 'cookie') return values
    return values.flatMap((value) => HeaderMap.splitMergedCookie(value))
  }
  /**
   * Effective origin of the request (`https://example.com:8443`), or `undefined` without
   * a valid `Host`. The default protocol is `options.protocol`, otherwise the socket one
   * (`RequestAbstract.getProtocol()`: TLS on Node/Express/Fastify, URL on
   * Bun), otherwise `'http'`. With `trustProxy: true` it uses **either** `Forwarded` (RFC
   * 7239, first element, quoted-strings respected) when it carries
   * `proto`/`host`, **or** the `X-Forwarded-Proto`/`X-Forwarded-Host` pair
   * (first value), never a mix of both. The host goes through an
   * allowlist (`ForwardedHeader.isHost`). Only turn `trustProxy` on behind
   * a proxy that rewrites these headers.
   */
  getOrigin(options: GetOriginOptions = {}): string | undefined {
    const headers = this.getHeaders()
    let protocol: string = options.protocol ?? this.base.getProtocol?.() ?? 'http'
    let host = headers.host
    if (options.trustProxy ?? this.trustProxy) {
      const pairs = ForwardedHeader.first(headers.forwarded ?? '')
      const fromForwarded = pairs.has('proto') || pairs.has('host')
      const proto = fromForwarded ? pairs.get('proto') : ForwardedHeader.firstValue(headers['x-forwarded-proto'])
      const forwardedHost = fromForwarded ? pairs.get('host') : ForwardedHeader.firstValue(headers['x-forwarded-host'])
      protocol = proto || protocol
      host = forwardedHost || host
    }
    protocol = protocol.toLowerCase()
    if (!host || (protocol !== 'http' && protocol !== 'https') || !ForwardedHeader.isHost(host)) return undefined
    return `${protocol}://${host.toLowerCase()}`
  }
  /** What happens to the rest of an upload over the limit (`drainCap`, `drainTimeoutMs`). */
  getDrainOptions(): DrainOptions {
    return { cap: this.drainCap, timeoutMs: this.drainTimeoutMs }
  }
  /** HTTP method, in uppercase. */
  getMethod() { return this.base.getMethod() }
  /** Request target: path **with** the query string (`/users?page=2`). See `getPath()`/`getSearch()`. */
  getPathname(): string {
    this.#target ??= this.base.getPathname()
    return this.#target
  }
  /** Only the path, without `?query` or `#fragment` (`/users`). */
  getPath(): string {
    if (this.#path !== undefined) return this.#path
    const target = this.getPathname()
    const end = target.search(/[?#]/)
    this.#path = end === -1 ? target : target.slice(0, end)
    return this.#path
  }
  /** The query string with the `?` (`'?page=2'`), or `''` when there is none. */
  getSearch(): string {
    const full = this.getPathname()
    const hash = full.indexOf('#')
    const target = hash === -1 ? full : full.slice(0, hash)
    const start = target.indexOf('?')
    return start === -1 || start === target.length - 1 ? '' : target.slice(start)
  }
  /** First value of `name` in the query (decoded), or `undefined`. */
  getQuery(name: string): string | undefined {
    return this.query().get(name) ?? undefined
  }
  /** Every value of `name` in the query, in order (`?a=1&a=2` → `['1', '2']`). */
  getQueryAll(name: string): string[] {
    return this.query().getAll(name)
  }
  /**
   * Aborted when the client disconnects before the end of the response (all
   * adapters). Created on first read; never `undefined` (without support from the
   * base, it is a signal that never aborts).
   */
  get signal(): AbortSignal {
    this.abortSignal ??= this.base.getSignal?.() ?? DisconnectSignal.never()
    return this.abortSignal
  }
  /**
   * Raw body as a stream, without parsing; `null` when something else consumed it. After
   * `getBody()` it replays the bytes; before it, a later `getBody()` rejects.
   *
   * @param options - `maxBytes` replaces `maxBodyBytes` for this stream (`Infinity`: no limit),
   * for consumers that do not buffer the body or have their own limit.
   */
  getBodyStream(options?: GetBodyStreamOptions): ReadableStream<Uint8Array> | null {
    const maxBytes = checkBodySetting('maxBytes', options?.maxBytes)
    const stream = this.base.getBodyStream?.() ?? null
    if (!stream) return null
    this.bodyState = 'streamed'
    const limit = maxBytes ?? this.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
    return limit === Infinity ? stream : BodyLimit.stream(stream, limit, this.getHeaders()['content-length'], this.getDrainOptions())
  }
  /** Client socket address (without `X-Forwarded-For`). */
  getIp(): string | undefined { return this.base.getIp?.() }

  /** Cached `URLSearchParams` of the query. */
  private query(): URLSearchParams {
    this.searchParams ??= new URLSearchParams(this.getSearch())
    return this.searchParams
  }

  /**
   * Assigns `extension` onto this request and types the request with it.
   *
   * @typeParam E - Members added to the request.
   * @param extension - Members to assign.
   * @returns This same request, typed with the merged extension.
   */
  extend<E extends Record<string, unknown>>(this: Request<Drive, Extension>, extension: E): Request<Drive, Extension & E> {
    return Object.assign(this, extension)
  }
}

/**
 * `AsterRequest` with the extensions applied by `extend()` (merged with the `Request` constructor).
 * Exception to the `types/` rule: the type must sit next to `const Request` so that the
 * type+value merge comes from a single `export *` source in `index.ts` (two sources would be ambiguous).
 */
export type Request<
  Drive extends Runtime = Runtime.Node,
  Extension extends Record<string, unknown> = {}
> = AsterRequest<Drive, Extension> & Extension

export const Request: RequestConstructor = AsterRequest
