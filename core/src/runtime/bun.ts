import {
  BodyAbortedError,
  BodyReadError,
  BodyTooLargeError,
  DEFAULT_MAX_BODY_BYTES,
  Request as AsterRequest,
  Runtime,
  type BaseBodyOptions,
  type BunServerAddress,
  type RequestAbstract
} from '@asterflow/request'
import { BodyLimit, BodyParser, requestTarget } from '@asterflow/request/internal'
import { AsterResponse, HttpErrorBody, type ResponseStreamError } from '@asterflow/response'
import type { Server } from 'bun'
import type { ListenOptions, ServerHandle } from '../types/runtime'
import { DEFAULT_GRACE_MS, type Adapter } from './index'
import { IncomingBody } from './IncomingBody'

/** Default `maxRequestBodySize` of `Bun.serve`. */
const BUN_MAX_BODY_BYTES = 128 * 1024 * 1024

/**
 * Serves the app with `Bun.serve`. The socket handlers (`upgrades.set()`) are read
 * here, so they must be set before `listen()`.
 *
 * @param adapter - Adapter of the app.
 * @param options - Port and interface.
 * @returns The running server.
 */
export function serve(adapter: Adapter, { port, hostname }: ListenOptions): ServerHandle {
  // Resolved once per `listen()`: mixins are already applied by then.
  const RequestClass = adapter.classes.get(AsterRequest)
  const onStreamError = (err: ResponseStreamError): void => adapter.reportStreamError(err)
  const websocket = adapter.upgrades.socket

  const send = (raw: globalThis.Request) => (response: AsterResponse, client: AsterRequest<Runtime>) => response.toResponse({ method: raw.method, onStreamError, silentStreamAbort: true }, client)
  const route = async (raw: globalThis.Request, server: Server<unknown>, incoming = request(raw, RequestClass, server)): Promise<Response> =>
    await adapter.dispatch(incoming, send(raw)) ?? new Response(null, { status: 500 })

  // Only with a `websocket` handler: without it Bun cannot upgrade, so the handlers never run and the request is routed normally.
  const upgrade = async (raw: globalThis.Request, server: Server<unknown>): Promise<Response | undefined> => {
    const incoming = request(raw, RequestClass, server)
    if (adapter.upgrades.size === 0 || !raw.headers.has('upgrade')) return route(raw, server, incoming)
    const tracked = track(server)
    if (!await adapter.upgrade({ runtime: Runtime.Bun, request: incoming, raw, server: tracked.server })) return route(raw, server, incoming)
    // Upgraded: Bun already answered 101 and `fetch` must return `undefined`.
    if (tracked.upgraded()) return undefined
    // Claimed without a successful `server.upgrade()`: nothing was answered, so the app answers 500.
    const err = new Error('Upgrade handler returned true without a successful server.upgrade()')
    adapter.logger.error('Upgrade handler failed', err)
    const refusal = new (adapter.classes.get(AsterResponse))().status(500).json(HttpErrorBody.internal(err))
    return await adapter.dispatch(incoming, send(raw), refusal) ?? new Response(null, { status: 500 })
  }

  // Bun answers an empty 413 by itself above this size, before the limit of the app applies.
  const maxRequestBodySize = Math.min(Math.max(adapter.limits.maxBodyBytes ?? 0, BUN_MAX_BODY_BYTES), Number.MAX_SAFE_INTEGER)
  const base = { port, hostname, maxRequestBodySize } satisfies Bun.Serve.HostnamePortServeOptions<unknown>
  const server: Server<unknown> = websocket ? Bun.serve({ ...base, fetch: upgrade, websocket }) : Bun.serve({ ...base, fetch: route })
  adapter.upgrades.serving = true

  return {
    server,
    async stop({ force, graceMs = DEFAULT_GRACE_MS }) {
      adapter.upgrades.serving = false
      if (force || graceMs === Infinity) return server.stop(force)
      let done = false
      const stopping = server.stop().finally(() => { done = true })
      // Grace over: drop the sockets, then wait at most 1 s more for handlers that never settle.
      const expired = sleep(graceMs).then(() => {
        if (done) return
        void server.stop(true).catch(() => {})
        return sleep(1000)
      })
      await Promise.race([stopping, expired])
    }
  }
}

/**
 * The server seen by the upgrade handlers: records whether `upgrade()` succeeded.
 * The other methods are bound to the real server (Bun's native methods need it as `this`).
 */
function track(server: Server<unknown>): { server: Server<unknown>, upgraded: () => boolean } {
  let upgraded = false
  const proxy = new Proxy(server, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target)
      if (key === 'upgrade') return (...args: Parameters<Server<unknown>['upgrade']>) => (upgraded = target.upgrade(...args))
      return typeof value === 'function' ? value.bind(target) : value
    }
  })
  return { server: proxy, upgraded: () => upgraded }
}

/** Resolves after `ms`, without holding the process open. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)).unref())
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

    // `toJSON()` (native to Bun, already lowercase) returns `set-cookie` as an array: joined
    // with `', '` like `HeaderMap.flatten` does on Node.
    getHeaders(): Record<string, string> {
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
