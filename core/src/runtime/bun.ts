import {
  BodyAbortedError,
  BodyLimit,
  BodyParser,
  BodyReadError,
  BodyTooLargeError,
  DEFAULT_MAX_BODY_BYTES,
  HeaderMap,
  Request as AsterRequest,
  requestTarget,
  Runtime,
  type BaseBodyOptions,
  type BunServerAddress,
  type RequestAbstract
} from '@asterflow/request'
import type { ResponseStreamError } from '@asterflow/response'
import type { Server } from 'bun'
import type { ListenOptions, ServerHandle } from '../types/runtime'
import { DEFAULT_GRACE_MS, type Adapter } from './index'
import { IncomingBody } from './IncomingBody'

/** Options of `Bun.serve`. */
type ServeOptions = Parameters<typeof Bun.serve<unknown>>[0]

/** How long `close()` waits for `stop(true)` after the grace period. */
const FORCE_SETTLE_MS = 1000
/** Default `maxRequestBodySize` of `Bun.serve`. */
const BUN_MAX_BODY_BYTES = 128 * 1024 * 1024

/**
 * Serves the app with `Bun.serve`.
 *
 * @param adapter - Adapter of the app.
 * @param options - Port and interface.
 * @returns The running server.
 */
export function serve(adapter: Adapter, { port, hostname }: ListenOptions): ServerHandle {
  // Resolved once per `listen()`: mixins are already applied by then.
  const RequestClass = adapter.classes.get(AsterRequest)
  const onStreamError = (err: ResponseStreamError): void => adapter.reportStreamError(err)
  // Socket handlers Bun has now (a cleared registry does not remove them from a running server).
  let socket = adapter.upgrades.socket

  const fetch = async (raw: globalThis.Request, server: Server<unknown>): Promise<Response | undefined> => {
    const incoming = request(raw, RequestClass, server)
    // Upgrade accepted: Bun already answered 101 and `fetch` must return `undefined`.
    // Without socket handlers the upgrade never happens, so the request goes on to routing.
    if (adapter.upgrades.size > 0 && raw.headers.has('upgrade') && await adapter.upgrade({ runtime: Runtime.Bun, request: incoming, raw, server })) {
      if (socket) return undefined
      adapter.logger.error('An upgrade handler returned true but no Bun websocket handler is registered (adapter.upgrades.socket); the request was routed normally')
    }
    const sent = await adapter.dispatch(incoming, (response, client) => response.toResponse({ method: raw.method, onStreamError, silentStreamAbort: true }, client))
    return sent ?? new Response(null, { status: 500 })
  }

  // Above it Bun answers an empty 413 by itself, before the limit of the app applies.
  const maxRequestBodySize = Math.min(Math.max(adapter.limits.maxBodyBytes ?? 0, BUN_MAX_BODY_BYTES), Number.MAX_SAFE_INTEGER)
  // Cast: Bun types `port`/`hostname` against the unix-socket variant of the options.
  const options = { ...(port === undefined ? {} : { port }), ...(hostname === undefined ? {} : { hostname }), maxRequestBodySize, fetch } as ServeOptions
  const server = Bun.serve(socket ? { ...options, websocket: socket } : options)

  // Socket handlers set after `listen()` are installed for new connections.
  let registered = socket
  const off = adapter.upgrades.onChange(() => {
    const next = adapter.upgrades.socket
    if (next === registered) return
    registered = next
    // Bun cannot drop `websocket` on reload: the removal applies on the next `listen()`.
    if (!next) {
      if (socket) adapter.logger.warn('The Bun websocket handler was removed while the server is running; Bun keeps the current handler and upgrades still succeed until the next listen()')
      return
    }
    if (next === socket) return
    try {
      server.reload({ ...options, websocket: next } as ServeOptions)
      socket = next
    } catch (err) {
      adapter.logger.error('Failed to install the new Bun websocket handler with server.reload(); the previous one stays active', err)
    }
  })

  return {
    server,
    async stop({ force, graceMs = DEFAULT_GRACE_MS }) {
      off()
      if (force || graceMs === Infinity) return server.stop(force)
      // The graceful stop may never resolve (body cancelled by BodyLimit, stuck handler).
      if (await within(server.stop(false), graceMs)) return
      // `stop(true)` closes the sockets at once, but its promise still waits for pending handlers.
      await within(server.stop(true).catch(() => {}), FORCE_SETTLE_MS)
    }
  }
}

/**
 * Waits for `work` at most `ms`.
 *
 * @returns `true` when it settled in time, `false` on timeout; a rejection is thrown.
 */
async function within(work: Promise<void>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<false>((resolve) => { timer = setTimeout(resolve, Math.max(0, ms), false) })
  try {
    return await Promise.race([work.then(() => true), timeout])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * `AsterRequest` over a Fetch `Request` (Bun).
 *
 * @param request - Native request.
 * @param Ctor - Request class of the app (with mixins); default `Request`.
 * @param server - The `Bun.Server` that received the request; without it `getIp()` is `undefined`.
 */
export function request(request: globalThis.Request, Ctor: typeof AsterRequest = AsterRequest, server?: BunServerAddress): AsterRequest<Runtime.Bun> {
  let bytes: Promise<Uint8Array> | undefined
  let size: number | undefined
  let claimed = false

  const readBytes = async (limit: number): Promise<Uint8Array> => {
    const declared = instance.getHeader('content-length')
    BodyLimit.checkDeclared(declared, limit)
    let stopTimeout!: () => void
    const expired = new Promise<never>((_, reject) => { stopTimeout = BodyLimit.timeout(instance.limits?.bodyTimeoutMs, reject) })
    try {
      // `request.body` materializes a `ReadableStream`, which is slow: it is only needed to
      // count the bytes of a body whose length was not declared.
      const read = declared !== undefined || limit === Infinity
        ? request.arrayBuffer().then((buffer) => new Uint8Array(buffer))
        : request.body ? BodyLimit.bytes(request.body, limit, instance.getDrainOptions()) : Promise.resolve(new Uint8Array())
      const value = await Promise.race([read, expired])
      // Only a hand-made `Request` can carry more than it declares.
      if (value.byteLength > limit) throw new BodyTooLargeError(limit)
      size = value.byteLength
      return value
    } catch (err) {
      throw BodyReadError.is(err) ? err : new BodyAbortedError(err)
    } finally {
      stopTimeout()
    }
  }

  const functions: RequestAbstract = {
    async getBody(options?: BaseBodyOptions): Promise<unknown> {
      const method = request.method
      // Fetch forbids a body on GET/HEAD: nothing to read.
      if (method === 'GET' || method === 'HEAD' || instance.getHeader('content-length') === '0') {
        size = 0
        return {}
      }
      if (claimed) throw new Error('The request body was already taken by getBodyStream(); call getBody() before it')
      if (!bytes && request.bodyUsed) return {}
      bytes ??= readBytes(options?.limit ?? instance.limits?.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES)
      return BodyParser.parse(await bytes, instance.getHeader('content-type'))
    },

    getBodySize: () => size,

    getBodyStream() {
      if (bytes) return IncomingBody.fromBuffer(bytes)
      if (claimed || request.bodyUsed || !request.body) return null
      claimed = true
      return request.body
    },

    getIp: () => server?.requestIP(request)?.address,

    getProtocol: () => request.url.startsWith('https:') ? 'https' : 'http',

    // Native to Bun: aborts when the client disconnects.
    getSignal: () => request.signal,

    // `toJSON()` (native, already lowercase) returns `set-cookie` as an array: joined with `', '`
    // like `HeaderMap.flatten` does on Node. It is a Bun extension: the standard `Headers` of
    // other runtimes goes through `HeaderMap.fromFetch`.
    getHeaders(): Record<string, string> {
      if (typeof request.headers.toJSON !== 'function') return HeaderMap.fromFetch(request.headers)
      const json = request.headers.toJSON()
      const cookies = json['set-cookie']
      if (cookies === undefined) return json
      const headers: Record<string, string> = json
      headers['set-cookie'] = cookies.join(', ')
      return headers
    },

    getTarget: () => requestTarget(request.url),

    // The Fetch `Request` already normalizes the method to uppercase.
    getMethod: () => request.method || 'GET'
  }

  const instance = new Ctor<Runtime.Bun>(request, functions)
  return instance
}
