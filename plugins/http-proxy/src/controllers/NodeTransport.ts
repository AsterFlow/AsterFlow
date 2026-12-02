import { Agent as HttpAgent, request as httpRequest, type IncomingMessage, type OutgoingHttpHeaders } from 'node:http'
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import { Readable, pipeline, type Transform } from 'node:stream'
import * as zlib from 'node:zlib'
import type { StreamBody } from '@asterflow/response'
import type { Upstream, UpstreamRequest } from '../types/upstream'

/** Decoder factory per `Content-Encoding` token (what undici `fetch` decodes). */
const DECODERS: ReadonlyMap<string, () => Transform> = new Map<string, () => Transform>([
  ['gzip', () => zlib.createGunzip()],
  ['x-gzip', () => zlib.createGunzip()],
  ['deflate', () => zlib.createInflate()],
  ['br', () => zlib.createBrotliDecompress()],
  // `createZstdDecompress` exists from Node 22.15/23.8 on: older runtimes pass zstd through.
  ...(typeof (zlib as { createZstdDecompress?: () => Transform }).createZstdDecompress === 'function'
    ? [['zstd', () => (zlib as unknown as { createZstdDecompress: () => Transform }).createZstdDecompress()] as const]
    : [])
])

/** Status codes that never carry a body (RFC 9110 §6.4.1). */
const NO_BODY_STATUS: ReadonlySet<number> = new Set([204, 205, 304])

/** Methods whose request may be repeated (RFC 9110 §9.2.2). */
const IDEMPOTENT: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS', 'TRACE', 'PUT', 'DELETE'])
/** Errors of a kept-alive connection that the upstream had already closed. */
const STALE_CODES: ReadonlySet<string | undefined> = new Set(['ECONNRESET', 'EPIPE'])
/**
 * How long (ms) an idle connection stays in the pool, unless the upstream announced a
 * shorter `Keep-Alive: timeout`. Below the usual 5 s of HTTP servers.
 */
const IDLE_TIMEOUT = 4_000

/** A reused connection turned out to be closed and the request can be repeated. */
class StaleConnection extends Error {}

/**
 * Upstream client on `node:http`/`node:https` with shared keep-alive agents.
 * Avoids undici `fetch` (WHATWG `Request`/`Response`/`Headers` objects and a
 * web-stream body per request): the upstream `IncomingMessage` is handed to the
 * response as it is (a Node `Readable` is an `AsyncIterable`), with no relay stream.
 */
export class NodeTransport {
  private static httpAgent: HttpAgent | undefined
  private static httpsAgent: HttpsAgent | undefined

  /** Static-only class; explicit so JSC counts the constructor as covered. */
  private constructor() {}

  /** Shared keep-alive agent for the protocol (created on first use). */
  static agent(protocol: string): HttpAgent {
    if (protocol === 'https:') return NodeTransport.httpsAgent ??= new HttpsAgent({ keepAlive: true, timeout: IDLE_TIMEOUT })
    return NodeTransport.httpAgent ??= new HttpAgent({ keepAlive: true, timeout: IDLE_TIMEOUT })
  }

  /** `true` on Node itself (not Bun or Deno, whose `fetch` is native). */
  static get isNode(): boolean {
    const versions = (globalThis as { process?: { versions?: Record<string, string | undefined> } }).process?.versions
    return versions?.node !== undefined && versions.bun === undefined && !('Deno' in globalThis)
  }

  /** Host of the target as a TLS name or address (IPv6 without brackets). */
  static hostname(url: URL): string {
    return url.hostname.replace(/^\[|\]$/g, '')
  }

  /**
   * Sends the request; resolves on the upstream headers, rejects with the socket/abort error.
   *
   * A kept-alive connection may have been closed by the upstream just before it was
   * reused. The request is then sent once more on another connection, but only when repeating it is
   * safe: an idempotent method without a body.
   */
  static async send(input: UpstreamRequest): Promise<Upstream> {
    const { method, headers } = input
    const payload = await NodeTransport.payload(input.body, method, headers)
    // Explicit: `node:http` does not frame the stream by itself for `DELETE`, `OPTIONS` and others,
    // and unframed bytes on a pooled connection would be read as the next request.
    if (payload instanceof Readable && !headers.has('content-length')) headers.set('transfer-encoding', 'chunked')
    const repeatable = payload === undefined && IDEMPOTENT.has(method)
    try {
      return NodeTransport.upstream(await NodeTransport.exchange(input, payload, repeatable), method)
    } catch (error) {
      if (!(error instanceof StaleConnection)) throw error
      return NodeTransport.upstream(await NodeTransport.exchange(input, payload, false), method)
    }
  }

  /**
   * One attempt.
   *
   * @param input - Request handed to the transport.
   * @param payload - Result of `payload()`.
   * @param repeatable - Reject with `StaleConnection` when a reused connection was already closed.
   * @returns The upstream response, as soon as its headers arrive.
   */
  static exchange({ url, method, headers, signal }: UpstreamRequest, payload: Readable | Uint8Array | string | undefined, repeatable: boolean): Promise<IncomingMessage> {
    const secure = url.protocol === 'https:'
    const hostname = NodeTransport.hostname(url)
    return new Promise((resolve, reject) => {
      const outgoing = (secure ? httpsRequest : httpRequest)(url, {
        method,
        headers: NodeTransport.outgoing(headers),
        agent: NodeTransport.agent(url.protocol),
        signal,
        // Without it the TLS name and the certificate check would follow the `Host` header. An address has no name.
        ...(secure ? { servername: isIP(hostname) === 0 ? hostname : '' } : {})
      }, resolve)
      outgoing.on('error', (error: NodeJS.ErrnoException) => {
        reject(repeatable && outgoing.reusedSocket && STALE_CODES.has(error.code) ? new StaleConnection() : error)
      })
      if (payload instanceof Readable) pipeline(payload, outgoing, NodeTransport.ignore)
      else outgoing.end(payload)
    })
  }

  /** `pipeline` already destroys both ends on error; the request error rejects `send`. */
  static ignore(): void {}

  /**
   * Bytes (or a stream) for the request body. Buffered bodies get an exact
   * `Content-Length`; `FormData`/`URLSearchParams` are encoded like `fetch` does
   * (boundary/`Content-Type` included); a bodiless non-GET/HEAD gets `Content-Length: 0`.
   */
  static async payload(body: RequestInit['body'], method: string, headers: Headers): Promise<Readable | Uint8Array | string | undefined> {
    if (body === undefined || body === null) {
      if (method !== 'GET' && method !== 'HEAD') headers.set('content-length', '0')
      return undefined
    }
    if (body instanceof ReadableStream) return Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0])
    let bytes: Uint8Array | string
    if (typeof body === 'string') bytes = body
    else if (body instanceof ArrayBuffer) bytes = new Uint8Array(body)
    else if (ArrayBuffer.isView(body)) bytes = new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
    else {
      // Blob, FormData, URLSearchParams: `Response` applies the Fetch body encoding rules.
      const encoded = new Response(body as ConstructorParameters<typeof Response>[0])
      const type = encoded.headers.get('content-type')
      if (type !== null && !headers.has('content-type')) headers.set('content-type', type)
      bytes = new Uint8Array(await encoded.arrayBuffer())
    }
    headers.set('content-length', String(typeof bytes === 'string' ? Buffer.byteLength(bytes) : bytes.byteLength))
    return bytes
  }

  /** `Headers` -> Node outgoing headers (repeated names already joined by `Headers`). */
  static outgoing(headers: Headers): OutgoingHttpHeaders {
    const out: OutgoingHttpHeaders = {}
    headers.forEach((value, name) => {
      out[name] = value
    })
    return out
  }

  /** Decoders for `Content-Encoding` (applied last-to-first), or `undefined` to pass it through. */
  static decoders(encoding: string | null): Array<() => Transform> | undefined {
    if (!encoding) return undefined
    const factories: Array<() => Transform> = []
    for (const part of encoding.split(',')) {
      const token = part.trim().toLowerCase()
      if (token === '' || token === 'identity') continue
      const factory = DECODERS.get(token)
      // An unknown coding cannot be undone: the whole body goes through encoded.
      if (!factory) return undefined
      factories.unshift(factory)
    }
    return factories.length > 0 ? factories : undefined
  }

  /** Wraps the `IncomingMessage` as an `Upstream` (headers built in one pass over `rawHeaders`). */
  static upstream(message: IncomingMessage, method: string): Upstream {
    const status = message.statusCode ?? 502
    const headers = new Headers()
    const raw = message.rawHeaders
    for (let index = 0; index < raw.length; index += 2) headers.append(raw[index] as string, raw[index + 1] as string)
    const hasBody = method !== 'HEAD' && !NO_BODY_STATUS.has(status)
    const decoders = NodeTransport.decoders(headers.get('content-encoding'))
    return {
      status,
      headers,
      // Also for `HEAD`: the length announced there is the encoded one, not what a `GET` would deliver.
      decoded: decoders !== undefined,
      body: (finish) => NodeTransport.body(message, decoders, hasBody, finish),
      cancel: () => {
        message.destroy()
      }
    }
  }

  /** The message itself (or its decoder chain); `finish` runs when the socket side closes. */
  static body(message: IncomingMessage, decoders: Array<() => Transform> | undefined, hasBody: boolean, finish: () => void): StreamBody {
    message.once('close', finish)
    if (!hasBody) {
      message.resume()
      return new ReadableStream<Uint8Array>({ start: (controller) => controller.close() })
    }
    if (!decoders) return message
    const stages = decoders.map((factory) => factory())
    // `pipeline` destroys every stage (and the upstream socket) on error or on early destroy.
    pipeline([message, ...stages], NodeTransport.ignore)
    return stages[stages.length - 1] as Transform
  }
}
