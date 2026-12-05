import { isIP } from 'node:net'
import { Readable } from 'node:stream'
import type { StreamBody } from '@asterflow/response'
import type { Dispatcher } from 'undici'
import type { Upstream, UpstreamRequest } from '../types/upstream'

/** Status codes that never carry a body (RFC 9110 §6.4.1). */
const NO_BODY_STATUS: ReadonlySet<number> = new Set([204, 205, 304])
/** How long (ms) an idle connection stays in the pool, unless the upstream announced a shorter `Keep-Alive: timeout`. */
const IDLE_TIMEOUT = 4_000

type Undici = typeof import('undici')
/** The npm package: Bun maps the bare `undici` to its own partial built-in, which has no `interceptors.decompress`. */
const UNDICI = 'undici/index.js'

/**
 * Upstream client on Node through `undici.request`: a shared keep-alive `Agent`, the
 * `decompress` interceptor (the same codings `fetch` decodes) and the `retry` interceptor
 * for a pooled connection the upstream already closed (idempotent methods without a body).
 * No WHATWG `Request`/`Response` objects: the undici body (a Node `Readable`) is streamed as is.
 * `undici` is loaded on first use, so Bun and Deno, which use their native `fetch`, never load it.
 */
export class NodeTransport {
  static #dispatcher: Promise<Dispatcher> | undefined

  /** Static-only class; explicit so JSC counts the constructor as covered. */
  private constructor() {}

  /** Shared dispatcher (created on first use). */
  static dispatcher(): Promise<Dispatcher> {
    return NodeTransport.#dispatcher ??= (import(UNDICI) as Promise<Undici>).then(({ Agent, Pool, buildConnector, interceptors }) => new Agent({
      keepAliveTimeout: IDLE_TIMEOUT,
      factory: (origin, options) => {
        const connector = buildConnector({})
        // undici takes the TLS name from the forwarded `Host`: it must be the target's name (an address has none).
        return new Pool(origin, {
          ...options,
          connect: (target, callback) => connector({ ...target, servername: isIP(NodeTransport.hostname(target)) === 0 ? target.hostname : undefined }, callback)
        })
      }
    }).compose(
      interceptors.retry({ maxRetries: 1, minTimeout: 0, timeoutFactor: 1, statusCodes: [], errorCodes: ['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET'] }),
      interceptors.decompress({ skipErrorResponses: false })
    ))
  }

  /** `true` on Node itself (not Bun or Deno, whose `fetch` is native). */
  static get isNode(): boolean {
    const versions = (globalThis as { process?: { versions?: Record<string, string | undefined> } }).process?.versions
    return versions?.node !== undefined && versions.bun === undefined && !('Deno' in globalThis)
  }

  /** Host of the target as a TLS name or address (IPv6 without brackets). */
  static hostname(url: Pick<URL, 'hostname'>): string {
    return url.hostname.replace(/^\[|\]$/g, '')
  }

  /** Sends the request; resolves on the upstream headers, rejects with the socket/abort error. */
  static async send(input: UpstreamRequest): Promise<Upstream> {
    const { url, method, headers, signal } = input
    const body = await NodeTransport.payload(input.body, method, headers)
    const response = await (await NodeTransport.dispatcher()).request({
      origin: url.origin,
      path: `${url.pathname}${url.search}`,
      method: method as Dispatcher.HttpMethod,
      headers: Object.fromEntries(headers),
      body,
      signal,
      // The proxy runs its own deadline (`UpstreamTimer`), which pauses while the client uploads.
      headersTimeout: 0,
      bodyTimeout: 0
    })
    return NodeTransport.upstream(response, method)
  }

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

  /** Wraps the undici response as an `Upstream`; `decompress` already removed the codings it decoded. */
  static upstream({ statusCode, headers: raw, body }: Dispatcher.ResponseData, method: string): Upstream {
    const headers = new Headers()
    for (const [name, value] of Object.entries(raw)) {
      for (const item of [value ?? []].flat()) headers.append(name, item)
    }
    const hasBody = method !== 'HEAD' && !NO_BODY_STATUS.has(statusCode)
    return {
      status: statusCode,
      headers,
      decoded: false,
      body: (finish) => NodeTransport.body(body, hasBody, finish),
      cancel: () => {
        // Destroying an unread undici body emits `RequestAbortedError`: expected here.
        body.on('error', () => {}).destroy()
      }
    }
  }

  /** The undici body itself; `finish` runs when it closes. */
  static body(body: Dispatcher.ResponseData['body'], hasBody: boolean, finish: () => void): StreamBody {
    body.once('close', finish)
    if (hasBody) return body
    body.resume()
    return new ReadableStream<Uint8Array>({ start: (controller) => controller.close() })
  }
}
