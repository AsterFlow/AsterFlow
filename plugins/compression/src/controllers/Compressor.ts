import path from 'node:path'
import { Readable, pipeline, type Transform } from 'node:stream'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import zlib from 'node:zlib'
import type { HookRoute, PluginLogger } from '@asterflow/plugin'
import type { AnyAsterRequest } from '@asterflow/request'
import { ResponseStream, type AsterResponse, type StreamBody } from '@asterflow/response'
import type { CompressionOptions, Encoding, RouteCompressionOptions } from '../types/compression'
import { AcceptEncoding } from './AcceptEncoding'
import { CompressibleType } from './CompressibleType'

type Options = CompressionOptions & Required<Pick<CompressionOptions, 'encodings' | 'threshold' | 'compressStreams' | 'weakenEtag'>>
type ResolvedOptions = Options & { available: readonly Encoding[] }
type RouteOptions = RouteCompressionOptions
type ZlibParams = zlib.ZlibOptions | zlib.BrotliOptions | zlib.ZstdOptions
type BufferCompressor = (input: Uint8Array, options: ZlibParams) => Promise<Buffer>

const NO_TRANSFORM = /(?:^|,)\s*no-transform\s*(?:,|$)/i
const TEXT_MODE = /^text\/|[+/](?:json|xml|javascript)$/
const DIGITS = /^\d+$/

/**
 * Decide se e como comprimir uma resposta já final (`onSend`) e troca o corpo
 * por `replaceBody`, mantendo status, cabeçalhos e `Set-Cookie`.
 */
export class Compressor {
  static readonly ENCODINGS: readonly Encoding[] = ['br', 'gzip', 'deflate', 'zstd']
  static readonly DEFAULTS: Options = {
    encodings: ['br', 'gzip', 'deflate'],
    threshold: 1024,
    compressStreams: true,
    weakenEtag: true
  }

  /** Limites de nível (ZSTD: `ZSTD_minCLevel()`..`ZSTD_maxCLevel()`). */
  static readonly LEVELS = {
    brotli: [zlib.constants.BROTLI_MIN_QUALITY, zlib.constants.BROTLI_MAX_QUALITY],
    gzip: [-1, 9],
    deflate: [-1, 9],
    zstd: [-131072, 22]
  } as const

  /** `ZSTD_c_compressionLevel` (o `zlib.constants` só o expõe quando há zstd). */
  private static readonly ZSTD_LEVEL = 100

  /** Lookup tardio (`zlib[x]` na chamada) para respeitar substituições/spies do módulo. */
  private static readonly BUFFER: Record<Encoding, BufferCompressor> = {
    br: (input, options) => Compressor.run((cb) => zlib.brotliCompress(input, options as zlib.BrotliOptions, cb)),
    gzip: (input, options) => Compressor.run((cb) => zlib.gzip(input, options as zlib.ZlibOptions, cb)),
    deflate: (input, options) => Compressor.run((cb) => zlib.deflate(input, options as zlib.ZlibOptions, cb)),
    zstd: (input, options) => Compressor.run((cb) => zlib.zstdCompress(input, options as zlib.ZstdOptions, cb))
  }

  /** `ZSTD_e_flush` (idem: só exposto quando há zstd). */
  private static readonly ZSTD_FLUSH = 1

  /**
   * Streams com flush a cada escrita: sem isso o zlib segura a saída até ~16 KiB
   * ou o fim, e streams progressivos (ndjson, HTML em chunks) travam no cliente.
   */
  private static readonly STREAM: Record<Encoding, (options: ZlibParams) => Transform> = {
    br: (options) => zlib.createBrotliCompress({ ...options, flush: zlib.constants.BROTLI_OPERATION_FLUSH } as zlib.BrotliOptions),
    gzip: (options) => zlib.createGzip({ ...options, flush: zlib.constants.Z_SYNC_FLUSH } as zlib.ZlibOptions),
    deflate: (options) => zlib.createDeflate({ ...options, flush: zlib.constants.Z_SYNC_FLUSH } as zlib.ZlibOptions),
    zstd: (options) => zlib.createZstdCompress({ ...options, flush: Compressor.ZSTD_FLUSH } as zlib.ZstdOptions)
  }

  readonly options: Options
  private readonly resolved: ResolvedOptions
  private readonly routeCache = new WeakMap<RouteOptions, ResolvedOptions>()

  constructor(options: CompressionOptions = {}) {
    Compressor.validate(options)
    this.options = { ...Compressor.DEFAULTS, ...Compressor.defined(options) }
    this.resolved = Compressor.resolve(this.options)
  }

  /** `zstd` só quando o `node:zlib` do runtime o tem (Node 22.15+/23.8+, Bun). */
  static supports(encoding: Encoding): boolean {
    return encoding !== 'zstd' || typeof (zlib as Partial<typeof zlib>).createZstdCompress === 'function'
  }

  /** Valida opções globais ou de rota; lança `TypeError` na inicialização em vez de falhar a cada request. */
  static validate(options: CompressionOptions | RouteCompressionOptions): void {
    if (options.threshold !== undefined && !(Number.isFinite(options.threshold) && options.threshold >= 0)) {
      throw new TypeError(`compression: threshold must be a finite number >= 0 (got ${String(options.threshold)})`)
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

  /** Comprime `response` no lugar quando cabível. Falhas deixam a resposta sem coding. */
  async apply(
    request: AnyAsterRequest,
    response: AsterResponse,
    router?: HookRoute,
    logger?: PluginLogger
  ): Promise<void> {
    const route = router?.route.extensions.compression
    if (route === false) return
    const options = route ? this.forRoute(route, logger) : this.resolved

    const { status, headers, body } = response.getOutgoing()
    if (status === 304) {
      this.revalidate(request, response, headers, options, logger)
      return
    }
    const isHead = request.getMethod().toUpperCase() === 'HEAD'
    const size = this.measure(body, headers, isHead)
    if (size === null || this.isBodilessStatus(status)) return
    const isStream = ResponseStream.isStream(body)
    if (isStream && !options.compressStreams) return

    const contentType = headers.get('content-type') ?? undefined
    if (!this.eligible(headers, contentType, response, options, logger)) return

    // A representação varia com Accept-Encoding mesmo quando esta resposta sai sem coding.
    this.setVary(response, headers.get('vary'))
    // Parciais (206/416/Content-Range) levam o mesmo Vary do 200 (RFC 9110 §15.3.7), mas o corpo nunca é recodificado.
    if (this.isPartial(status, headers)) return

    const chosen = AcceptEncoding.negotiate(request.getHeaders()['accept-encoding'], options.available)
    if (chosen === null || chosen === 'identity') return
    if (size !== undefined && size < options.threshold) return

    const typed = contentType === undefined ? {} : { contentType }
    try {
      if (isHead) {
        // HEAD espelha os headers do GET (RFC 9110 §9.3.2); o tamanho comprimido é desconhecido.
        response.removeHeader('Content-Length')
      } else if (isStream) {
        response.replaceBody(this.compressStream(chosen, body as StreamBody, options, contentType, logger), typed)
      } else {
        const bytes = await this.compressBuffer(chosen, body as string | Uint8Array, options, contentType)
        response.replaceBody(bytes, { length: bytes.byteLength, ...typed })
      }
    } catch (err) {
      logger?.warn('Compression failed; sending the response uncompressed', { error: err })
      return
    }

    response.removeHeader('Content-Encoding').setHeader('Content-Encoding', chosen)
    // Ranges se refeririam à representação codificada, que muda a cada request (RFC 9110 §14.3).
    if (headers.has('accept-ranges')) response.removeHeader('Accept-Ranges').setHeader('Accept-Ranges', 'none')
    const etag = headers.get('etag')
    if (options.weakenEtag && etag && !etag.startsWith('W/')) response.removeHeader('ETag').setHeader('ETag', `W/${etag}`)
  }

  /**
   * 304 carrega os mesmos Vary/ETag que o 200 levaria (RFC 9110 §15.4.5);
   * corpo e Content-Encoding nunca são tocados.
   */
  private revalidate(
    request: AnyAsterRequest,
    response: AsterResponse,
    headers: Headers,
    options: ResolvedOptions,
    logger?: PluginLogger
  ): void {
    // O core preserva o Content-Type num 304: quando presente, é usado direto. A inferência
    // pela extensão só cobre produtores que o removem de propósito (ex.: @asterflow/static,
    // StaticResponse, RFC 9110 §15.4.5) — interop com static, não workaround do core.
    const pathname = request.getPathname()
    const contentType = headers.get('content-type')
      ?? (pathname ? CompressibleType.byExtension(path.extname(pathname)) : undefined)
    if (!this.eligible(headers, contentType, response, options, logger)) return
    // Como em `apply`: Vary vai em toda resposta elegível, comprimida ou não.
    this.setVary(response, headers.get('vary'))
    // A negociação só decide se o ETag deve ser enfraquecido.
    const chosen = AcceptEncoding.negotiate(request.getHeaders()['accept-encoding'], options.available)
    if (chosen === null || chosen === 'identity') return
    const etag = headers.get('etag')
    if (!options.weakenEtag || !etag || etag.startsWith('W/')) return
    // Validador forte no If-None-Match = o cliente guardou um 200 com ETag forte
    // (variante pré-comprimida/identity): o 304 o mantém para não trocar os metadados.
    const tags = (request.getHeaders()['if-none-match'] ?? '').split(',').map((tag) => tag.trim())
    if (tags.includes(etag) && !tags.includes(`W/${etag}`)) return
    response.removeHeader('ETag').setHeader('ETag', `W/${etag}`)
  }

  /** Checagens comuns a `apply` e `revalidate`: coding existente, `no-transform` e filtro. */
  private eligible(
    headers: Headers,
    contentType: string | undefined,
    response: AsterResponse,
    options: ResolvedOptions,
    logger?: PluginLogger
  ): boolean {
    const encoding = headers.get('content-encoding')
    if (encoding && encoding.trim().toLowerCase() !== 'identity') return false
    if (NO_TRANSFORM.test(headers.get('cache-control') ?? '')) return false
    try {
      return options.filter ? options.filter(contentType, response) : CompressibleType.test(contentType)
    } catch (err) {
      logger?.warn('Compression filter threw; sending the response uncompressed', { error: err })
      return false
    }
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

  private static defined<T extends object>(options: T): Partial<T> {
    return Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)) as Partial<T>
  }

  private static resolve(options: Options): ResolvedOptions {
    return { ...options, available: options.encodings.filter((enc) => Compressor.supports(enc)) }
  }

  /** Opções da rota mescladas uma única vez por objeto de extensão. */
  private forRoute(route: RouteOptions, logger?: PluginLogger): ResolvedOptions {
    let merged = this.routeCache.get(route)
    if (!merged) {
      if (route.encodings?.includes('zstd') && !Compressor.supports('zstd')) {
        logger?.warn('zstd was requested for a route but this runtime\'s node:zlib does not support it; it will not be offered')
      }
      merged = route.encodings === undefined
        ? { ...this.resolved, ...Compressor.defined(route), available: this.resolved.available }
        : Compressor.resolve({ ...this.options, ...Compressor.defined(route) })
      this.routeCache.set(route, merged)
    }
    return merged
  }

  /**
   * `null` sem corpo; senão o tamanho em bytes, ou `undefined` quando
   * desconhecido (stream sem `Content-Length` válido).
   */
  private measure(body: unknown, headers: Headers, isHead: boolean): number | undefined | null {
    if (body === null || body === undefined) return null
    let size: number | undefined
    if (typeof body === 'string') size = Buffer.byteLength(body)
    else if (body instanceof Uint8Array) size = body.byteLength
    else if (body instanceof Blob) {
      // HEAD de quem só declara o tamanho (ex.: @asterflow/static): Blob vazio + Content-Length do GET.
      const length = isHead && body.size === 0 ? headers.get('content-length')?.trim() : undefined
      size = length && DIGITS.test(length) ? Number(length) : body.size
    } else {
      const length = headers.get('content-length')?.trim()
      return length && DIGITS.test(length) ? Number(length) : undefined
    }
    return size > 0 ? size : null
  }

  /** Sem conteúdo: 1xx/204/205/304. */
  private isBodilessStatus(status: number): boolean {
    return status < 200 || ResponseStream.isNullBodyStatus(status)
  }

  /**
   * Parcial: 206, 416 (com ou sem `Content-Range`) ou qualquer `Content-Range`.
   * Comprimir quebraria os ranges, que se referem à representação sem coding.
   */
  private isPartial(status: number, headers: Headers): boolean {
    return status === 206 || status === 416 || headers.has('content-range')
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

  private zlibOptions(encoding: Encoding, options: Options, contentType: string | undefined, size?: number): ZlibParams {
    switch (encoding) {
    case 'br': {
      const essence = contentType?.split(';')[0]!.trim().toLowerCase() ?? ''
      const params: Record<number, number> = {
        [zlib.constants.BROTLI_PARAM_QUALITY]: options.brotli?.quality ?? 4,
        [zlib.constants.BROTLI_PARAM_MODE]: TEXT_MODE.test(essence) ? zlib.constants.BROTLI_MODE_TEXT : zlib.constants.BROTLI_MODE_GENERIC
      }
      if (size !== undefined) params[zlib.constants.BROTLI_PARAM_SIZE_HINT] = size
      return { params }
    }
    case 'zstd':
      return { params: { [Compressor.ZSTD_LEVEL]: options.zstd?.level ?? 3 } }
    default:
      return { level: options[encoding]?.level ?? zlib.constants.Z_DEFAULT_COMPRESSION }
    }
  }

  private async compressBuffer(encoding: Encoding, body: string | Uint8Array, options: Options, contentType: string | undefined): Promise<Uint8Array> {
    const input = typeof body === 'string' ? Buffer.from(body) : body
    const out = await Compressor.BUFFER[encoding](input, this.zlibOptions(encoding, options, contentType, input.byteLength))
    return new Uint8Array(out.buffer, out.byteOffset, out.byteLength)
  }

  /** Fonte → Transform do zlib (com backpressure); o Transform é um `AsyncIterable`, aceito como `StreamBody`. */
  private compressStream(encoding: Encoding, body: StreamBody, options: Options, contentType: string | undefined, logger?: PluginLogger): Transform {
    const size = body instanceof Blob ? body.size : undefined
    const transform = Compressor.STREAM[encoding](this.zlibOptions(encoding, options, contentType, size))
    const web = body instanceof Blob ? body.stream() : body
    const source = web instanceof ReadableStream ? Readable.fromWeb(web as NodeReadableStream) : Readable.from(web)
    // Uma falha da fonte destrói o Transform com o erro (o cliente não recebe um fim válido);
    // abortos do cliente (ERR_STREAM_PREMATURE_CLOSE) não são logados.
    pipeline(source, transform, (err) => {
      if (err && (err as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE') {
        logger?.warn('Compressed stream failed; the response was truncated', { error: err })
      }
    })
    return transform
  }
}
