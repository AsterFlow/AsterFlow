import path from 'node:path'
import { Readable, pipeline, type Transform } from 'node:stream'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import zlib from 'node:zlib'
import compressible from 'compressible'
import Negotiator from 'negotiator'
import { assertKnownOptions, mergeDefined, type HookRoute, type PluginLogger } from '@asterflow/plugin'
import type { AnyAsterRequest } from '@asterflow/request'
import { MimeTypes, Outgoing, ResponseStream, type AsterResponse, type StreamBody } from '@asterflow/response'
import type { CompressionOptions, Encoding, RouteCompressionOptions } from '../types/compression'
import type { BufferCompressor, EncodeContext, Options, ResolvedOptions, SyncBufferCompressor, ZlibParams } from '../types/compressor'

const NO_TRANSFORM = /(?:^|,)\s*no-transform\s*(?:,|$)/i
const TEXT_MODE = /^text\/|[+/](?:json|xml|javascript)$/
const UNFLAGGED = new Set(['application/x-ndjson', 'application/ndjson', 'application/graphql', 'application/csv'])
const DIGITS = /^\d+$/
const ROUTE_OPTIONS: readonly (keyof RouteCompressionOptions)[] = ['threshold', 'encodings', 'brotli', 'gzip', 'deflate', 'zstd']
const OPTIONS: readonly (keyof CompressionOptions)[] = [...ROUTE_OPTIONS, 'syncThreshold', 'filter', 'compressStreams', 'weakenEtag']
/** Names other compression libraries use. */
const ALIASES: Readonly<Record<string, keyof CompressionOptions>> = { minSize: 'threshold', minLength: 'threshold', br: 'brotli', encoding: 'encodings' }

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

/**
 * Decides whether and how to compress an already final response (`onSend`) and replaces the body
 * through `replaceBody`, keeping status, headers and `Set-Cookie`.
 */
export class Compressor {
  static readonly ENCODINGS: readonly Encoding[] = ['br', 'gzip', 'deflate', 'zstd']
  static readonly DEFAULTS: Options = {
    encodings: ['br', 'gzip', 'deflate'],
    threshold: 1024,
    syncThreshold: 16 * 1024,
    compressStreams: true,
    weakenEtag: true
  }

  /** Level limits (ZSTD: `ZSTD_minCLevel()`..`ZSTD_maxCLevel()`). */
  static readonly LEVELS = {
    brotli: [zlib.constants.BROTLI_MIN_QUALITY, zlib.constants.BROTLI_MAX_QUALITY],
    gzip: [-1, 9],
    deflate: [-1, 9],
    zstd: [-131072, 22]
  } as const

  /** `ZSTD_c_compressionLevel` (`zlib.constants` only exposes it when zstd exists). */
  private static readonly ZSTD_LEVEL = 100

  /** Late lookup (`zlib[x]` at call time) to honor module replacements/spies. */
  private static readonly BUFFER: Record<Encoding, BufferCompressor> = {
    br: (input, options) => Compressor.run((cb) => zlib.brotliCompress(input, options as zlib.BrotliOptions, cb)),
    gzip: (input, options) => Compressor.run((cb) => zlib.gzip(input, options as zlib.ZlibOptions, cb)),
    deflate: (input, options) => Compressor.run((cb) => zlib.deflate(input, options as zlib.ZlibOptions, cb)),
    zstd: (input, options) => Compressor.run((cb) => zlib.zstdCompress(input, options as zlib.ZstdOptions, cb))
  }

  /** Sync variants for small bodies (late lookup as in `BUFFER`). */
  private static readonly BUFFER_SYNC: Record<Encoding, SyncBufferCompressor> = {
    br: (input, options) => zlib.brotliCompressSync(input, options as zlib.BrotliOptions),
    gzip: (input, options) => zlib.gzipSync(input, options as zlib.ZlibOptions),
    deflate: (input, options) => zlib.deflateSync(input, options as zlib.ZlibOptions),
    zstd: (input, options) => zlib.zstdCompressSync(input, options as zlib.ZstdOptions)
  }

  /** `ZSTD_e_flush` (same: only exposed when zstd exists). */
  private static readonly ZSTD_FLUSH = 1

  /**
   * Streams that flush on every write: without it zlib holds the output until ~16 KiB
   * or the end, and progressive streams (ndjson, chunked HTML) stall on the client.
   */
  private static readonly STREAM: Record<Encoding, (options: ZlibParams) => Transform> = {
    br: (options) => zlib.createBrotliCompress({ ...options, flush: zlib.constants.BROTLI_OPERATION_FLUSH } as zlib.BrotliOptions),
    gzip: (options) => zlib.createGzip({ ...options, flush: zlib.constants.Z_SYNC_FLUSH } as zlib.ZlibOptions),
    deflate: (options) => zlib.createDeflate({ ...options, flush: zlib.constants.Z_SYNC_FLUSH } as zlib.ZlibOptions),
    zstd: (options) => zlib.createZstdCompress({ ...options, flush: Compressor.ZSTD_FLUSH } as zlib.ZstdOptions)
  }

  readonly options: Options
  private readonly resolved: ResolvedOptions
  private readonly routeCache = new WeakMap<RouteCompressionOptions, ResolvedOptions>()
  /** Options object → zlib params without a size hint, built once per encoding/brotli mode. */
  private readonly paramsCache = new WeakMap<Options, Map<string, ZlibParams>>()

  constructor(options: CompressionOptions = {}) {
    assertKnownOptions('compression', options, OPTIONS, ALIASES)
    Compressor.validate(options)
    this.options = mergeDefined<Options>(Compressor.DEFAULTS, options)
    this.resolved = Compressor.resolve(this.options)
  }

  /** `zstd` only when the runtime `node:zlib` has it (Node 22.15+/23.8+, Bun). */
  static supports(encoding: Encoding): boolean {
    return encoding !== 'zstd' || typeof (zlib as Partial<typeof zlib>).createZstdCompress === 'function'
  }

  /** `validate` for the options of `.compression({...})`, which also refuses an unknown name. */
  static validateRoute(options: RouteCompressionOptions): void {
    assertKnownOptions('compression: .compression()', options, ROUTE_OPTIONS, ALIASES)
    Compressor.validate(options)
  }

  /** Validates the values of global or route options; throws `TypeError` at initialization instead of failing on every request. */
  static validate(options: CompressionOptions | RouteCompressionOptions): void {
    for (const name of ['threshold', 'syncThreshold'] as const) {
      const value = (options as CompressionOptions)[name]
      if (value !== undefined && !(Number.isFinite(value) && value >= 0)) {
        throw new TypeError(`compression: ${name} must be a finite number >= 0 (got ${String(value)})`)
      }
    }
    if (options.encodings !== undefined) {
      if (!Array.isArray(options.encodings)) throw new TypeError('compression: encodings must be an array')
      for (const encoding of options.encodings) {
        if (!Compressor.ENCODINGS.includes(encoding)) {
          throw new TypeError(`compression: unknown encoding ${JSON.stringify(encoding)} (expected ${Compressor.ENCODINGS.join(', ')})`)
        }
      }
    }
    const loose = options as Partial<Record<string, unknown>>
    if (loose.filter !== undefined && typeof loose.filter !== 'function') {
      throw new TypeError('compression: filter must be a function')
    }
    for (const flag of ['compressStreams', 'weakenEtag']) {
      if (loose[flag] !== undefined && typeof loose[flag] !== 'boolean') {
        throw new TypeError(`compression: ${flag} must be a boolean (got ${String(loose[flag])})`)
      }
    }
    Compressor.checkLevel('brotli.quality', options.brotli?.quality, Compressor.LEVELS.brotli)
    Compressor.checkLevel('gzip.level', options.gzip?.level, Compressor.LEVELS.gzip)
    Compressor.checkLevel('deflate.level', options.deflate?.level, Compressor.LEVELS.deflate)
    Compressor.checkLevel('zstd.level', options.zstd?.level, Compressor.LEVELS.zstd)
  }

  /** Compresses `response` in place when applicable. Failures leave the response without a coding. */
  async apply(
    request: AnyAsterRequest,
    response: AsterResponse,
    router?: HookRoute,
    logger?: PluginLogger
  ): Promise<void> {
    await this.process(request, response, router, logger)
  }

  /**
   * Same as `apply()`, but synchronous when there is nothing to compress (small,
   * ineligible or refused bodies): the plugin hook allocates no `Promise` nor `Headers` for them.
   */
  process(
    request: AnyAsterRequest,
    response: AsterResponse,
    router?: HookRoute,
    logger?: PluginLogger
  ): Promise<void> | undefined {
    const route = router?.definition.extensions.compression
    if (route === false) return
    const options = route ? this.forRoute(route, logger) : this.resolved

    const outgoing = Outgoing.from(response.serialize())
    const { status, body } = outgoing
    if (status === 304) {
      this.revalidate(request, response, outgoing, options, logger)
      return
    }
    const isHead = request.getMethod().toUpperCase() === 'HEAD'
    const size = this.measure(outgoing, isHead)
    if (size === null || this.isBodilessStatus(status)) return
    const isStream = ResponseStream.isStream(body)
    if (isStream && !options.compressStreams) return

    const contentType = outgoing.get('content-type') ?? undefined
    if (!this.eligible(outgoing, contentType, response, options, logger)) return

    // The representation varies with Accept-Encoding even when this response goes out without a coding.
    this.setVary(response, outgoing.get('vary'))
    // Partials (206/416/Content-Range) carry the same Vary as the 200 (RFC 9110 §15.3.7), but the body is never re-encoded.
    if (this.isPartial(outgoing)) return

    // Cheap size check first: small bodies never pay for the Accept-Encoding negotiation.
    if (size !== undefined && size < options.threshold) return
    const chosen = Compressor.negotiate(request.getHeaders()['accept-encoding'], options.available)
    if (chosen === undefined) return
    return this.encode(chosen, response, outgoing, { contentType, isHead, options, logger })
  }

  /** Replaces the body with its `encoding` version and fixes the headers that described it. */
  private async encode(chosen: Encoding, response: AsterResponse, outgoing: Outgoing, { contentType, isHead, options, logger }: EncodeContext): Promise<void> {
    const { body } = outgoing
    const typed = contentType === undefined ? {} : { contentType }
    try {
      if (isHead) {
        // HEAD mirrors the GET headers (RFC 9110 §9.3.2); the compressed size is unknown.
        response.removeHeader('Content-Length')
        // Bun writes `Content-Length: 0` for a `HEAD` without a body; a stream has no length. A real one stays, for the core to release.
        if (!ResponseStream.isStream(body) || body instanceof Blob) response.replaceBody(new ReadableStream<Uint8Array>({ start: (controller) => controller.close() }), typed)
      } else if (ResponseStream.isStream(body)) {
        response.replaceBody(this.compressStream(chosen, body, options, contentType, logger), typed)
      } else {
        const bytes = await this.compressBuffer(chosen, body as string | Uint8Array, options, contentType)
        response.replaceBody(bytes, { length: bytes.byteLength, ...typed })
      }
    } catch (err) {
      logger?.warn('Compression failed; sending the response uncompressed', { error: err })
      return
    }

    response.removeHeader('Content-Encoding').setHeader('Content-Encoding', chosen)
    // Ranges would refer to the encoded representation, which changes on every request (RFC 9110 §14.3).
    if (outgoing.has('accept-ranges')) response.removeHeader('Accept-Ranges').setHeader('Accept-Ranges', 'none')
    const etag = outgoing.get('etag')
    if (options.weakenEtag && etag && !etag.startsWith('W/')) response.removeHeader('ETag').setHeader('ETag', `W/${etag}`)
  }

  /**
   * A 304 carries the same Vary/ETag the 200 would carry (RFC 9110 §15.4.5);
   * body and Content-Encoding are never touched.
   */
  private revalidate(
    request: AnyAsterRequest,
    response: AsterResponse,
    outgoing: Outgoing,
    options: ResolvedOptions,
    logger?: PluginLogger
  ): void {
    // The core keeps the Content-Type on a 304: when present, it is used directly. Inferring
    // from the extension only covers producers that remove it on purpose (e.g. @asterflow/static,
    // RFC 9110 §15.4.5).
    const pathname = request.getTarget()
    const contentType = outgoing.get('content-type')
      ?? (pathname ? MimeTypes.byExtension(path.extname(pathname)) : undefined)
    if (!this.eligible(outgoing, contentType, response, options, logger)) return
    // As in `apply`: Vary goes on every eligible response, compressed or not.
    this.setVary(response, outgoing.get('vary'))
    // The negotiation only decides whether the ETag must be weakened.
    const chosen = Compressor.negotiate(request.getHeaders()['accept-encoding'], options.available)
    if (chosen === undefined) return
    const etag = outgoing.get('etag')
    if (!options.weakenEtag || !etag || etag.startsWith('W/')) return
    // A strong validator in If-None-Match = the client stored a 200 with a strong ETag
    // (precompressed/identity variant): the 304 keeps it so the metadata does not change.
    const tags = (request.getHeaders()['if-none-match'] ?? '').split(',').map((tag) => tag.trim())
    if (tags.includes(etag) && !tags.includes(`W/${etag}`)) return
    response.removeHeader('ETag').setHeader('ETag', `W/${etag}`)
  }

  /** Checks shared by `apply` and `revalidate`: existing coding, `no-transform` and filter. */
  private eligible(
    outgoing: Outgoing,
    contentType: string | undefined,
    response: AsterResponse,
    options: ResolvedOptions,
    logger?: PluginLogger
  ): boolean {
    const encoding = outgoing.get('content-encoding')
    if (encoding && encoding.trim().toLowerCase() !== 'identity') return false
    if (NO_TRANSFORM.test(outgoing.get('cache-control') ?? '')) return false
    try {
      return options.filter ? options.filter(contentType, response) : Compressor.compressible(contentType)
    } catch (err) {
      logger?.warn('Compression filter threw; sending the response uncompressed', { error: err })
      return false
    }
  }

  /** Best coding of `available` for `Accept-Encoding` (via `negotiator`); `undefined` to send without one. */
  static negotiate(header: string | undefined, available: readonly Encoding[]): Encoding | undefined {
    if (!header) return undefined
    const list = [...available, 'identity']
    const [chosen] = (new Negotiator({ headers: { 'accept-encoding': accepted(header) } }) as Negotiated).encodings(list, { preferred: list })
    return chosen === undefined || chosen === 'identity' ? undefined : chosen as Encoding
  }

  /**
   * Default filter: `compressible` (mime-db), plus the text formats mime-db leaves unflagged
   * (NDJSON, GraphQL, CSV). `text/event-stream` is excluded: SSE must flush immediately.
   */
  static compressible(contentType: string | undefined): boolean {
    const essence = contentType?.split(';')[0]!.trim().toLowerCase()
    if (!essence || essence === 'text/event-stream') return false
    return compressible(essence) ?? UNFLAGGED.has(essence)
  }

  private static run(fn: (cb: (err: Error | null, out: Buffer) => void) => void): Promise<Buffer> {
    return new Promise((resolve, reject) => fn((err, out) => (err ? reject(err) : resolve(out))))
  }

  private static checkLevel(name: string, value: number | undefined, [min, max]: readonly [number, number]): void {
    if (value === undefined) return
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new TypeError(`compression: ${name} must be an integer between ${min} and ${max} (got ${String(value)})`)
    }
  }

  private static resolve(options: Options): ResolvedOptions {
    return { ...options, available: options.encodings.filter((enc) => Compressor.supports(enc)) }
  }

  /** Route options merged only once per extension object. */
  private forRoute(route: RouteCompressionOptions, logger?: PluginLogger): ResolvedOptions {
    let merged = this.routeCache.get(route)
    if (!merged) {
      if (route.encodings?.includes('zstd') && !Compressor.supports('zstd')) {
        logger?.warn('zstd was requested for a route but this runtime\'s node:zlib does not support it; it will not be offered')
      }
      merged = route.encodings === undefined
        ? mergeDefined<ResolvedOptions>(this.resolved, route)
        : Compressor.resolve(mergeDefined<Options>(this.options, route))
      this.routeCache.set(route, merged)
    }
    return merged
  }

  /**
   * `null` without a body; otherwise the size in bytes, or `undefined` when
   * unknown (stream without a valid `Content-Length`).
   */
  private measure(outgoing: Outgoing, isHead: boolean): number | undefined | null {
    const { body } = outgoing
    if (body === null || body === undefined) return null
    let size: number | undefined
    if (typeof body === 'string') size = Buffer.byteLength(body)
    else if (body instanceof Uint8Array) size = body.byteLength
    else if (body instanceof Blob) {
      // HEAD from producers that only declare the size (e.g. @asterflow/static): empty Blob + the GET Content-Length.
      const length = isHead && body.size === 0 ? outgoing.get('content-length') : undefined
      size = length && DIGITS.test(length) ? Number(length) : body.size
    } else {
      const length = outgoing.get('content-length')
      return length && DIGITS.test(length) ? Number(length) : undefined
    }
    return size > 0 ? size : null
  }

  /** No content: 1xx/204/205/304. */
  private isBodilessStatus(status: number): boolean {
    return status < 200 || ResponseStream.isNullBodyStatus(status)
  }

  /**
   * Partial: 206, 416 (with or without `Content-Range`) or any `Content-Range`.
   * Compressing would break the ranges, which refer to the representation without a coding.
   */
  private isPartial(outgoing: Outgoing): boolean {
    return outgoing.status === 206 || outgoing.status === 416 || outgoing.has('content-range')
  }

  private setVary(response: AsterResponse, current: string | null): void {
    if (!current) {
      response.setHeader('Vary', 'Accept-Encoding')
      return
    }
    const tokens = current.split(',').map((token) => token.trim().toLowerCase())
    if (tokens.includes('*') || tokens.includes('accept-encoding')) return
    response.removeHeader('Vary').setHeader('Vary', `${current}, Accept-Encoding`)
  }

  /** zlib params for `encoding`; the base object is cached per options and only the brotli size hint is added per call. */
  private zlibOptions(encoding: Encoding, options: Options, contentType: string | undefined, size?: number): ZlibParams {
    const text = encoding === 'br' && TEXT_MODE.test(contentType?.split(';')[0]!.trim().toLowerCase() ?? '')
    const key = text ? 'br:text' : encoding
    let cache = this.paramsCache.get(options)
    if (!cache) this.paramsCache.set(options, cache = new Map())
    let base = cache.get(key)
    if (!base) cache.set(key, base = Compressor.buildParams(encoding, options, text))
    if (encoding !== 'br' || size === undefined) return base
    return { params: { ...(base as zlib.BrotliOptions).params, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: size } }
  }

  private static buildParams(encoding: Encoding, options: Options, text: boolean): ZlibParams {
    switch (encoding) {
    case 'br':
      return {
        params: {
          [zlib.constants.BROTLI_PARAM_QUALITY]: options.brotli?.quality ?? 4,
          [zlib.constants.BROTLI_PARAM_MODE]: text ? zlib.constants.BROTLI_MODE_TEXT : zlib.constants.BROTLI_MODE_GENERIC
        }
      }
    case 'zstd':
      return { params: { [Compressor.ZSTD_LEVEL]: options.zstd?.level ?? 3 } }
    default:
      return { level: options[encoding]?.level ?? zlib.constants.Z_DEFAULT_COMPRESSION }
    }
  }

  private async compressBuffer(encoding: Encoding, body: string | Uint8Array, options: Options, contentType: string | undefined): Promise<Uint8Array> {
    const input = typeof body === 'string' ? Buffer.from(body) : body
    const params = this.zlibOptions(encoding, options, contentType, input.byteLength)
    const out = input.byteLength < options.syncThreshold
      ? Compressor.BUFFER_SYNC[encoding](input, params)
      : await Compressor.BUFFER[encoding](input, params)
    return new Uint8Array(out.buffer, out.byteOffset, out.byteLength)
  }

  /** Source → zlib Transform (with backpressure); the Transform is an `AsyncIterable`, accepted as a `StreamBody`. */
  private compressStream(encoding: Encoding, body: StreamBody, options: Options, contentType: string | undefined, logger?: PluginLogger): Transform {
    const size = body instanceof Blob ? body.size : undefined
    const transform = Compressor.STREAM[encoding](this.zlibOptions(encoding, options, contentType, size))
    const web = body instanceof Blob ? body.stream() : body
    const source = web instanceof ReadableStream ? Readable.fromWeb(web as NodeReadableStream) : Readable.from(web)
    // A source failure destroys the Transform with the error (the client does not get a valid end);
    // client aborts (ERR_STREAM_PREMATURE_CLOSE) are not logged.
    pipeline(source, transform, (err) => {
      if (err && (err as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE') {
        logger?.warn('Compressed stream failed; the response was truncated', { error: err })
      }
    })
    return transform
  }
}
