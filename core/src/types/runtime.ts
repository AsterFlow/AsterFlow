import type { Request, Runtime } from '@asterflow/request'
import type { IncomingMessage, Server as HttpServer } from 'http'
import type { Duplex } from 'stream'

/**
 * Structural (no dependency on `@asterflow/plugin`): `ClassRegistry` satisfies it.
 * `C extends object` (rather than a constructor) keeps the class generics during inference.
 */
export interface ClassResolver { get<C extends object>(base: C): C }

/**
 * Logger the runtime writes to. Structural: the `Logger` of `asterflow` satisfies
 * it, and so does any object with these three methods.
 */
export interface AdapterLogger {
  /**
   * @param message - Log line.
   * @param details - Extra fields.
   */
  debug(message: string, details?: Record<string, unknown>): void
  /**
   * @param message - Log line.
   * @param details - Extra fields.
   */
  warn(message: string, details?: Record<string, unknown>): void
  /**
   * @param message - Log line.
   * @param error - What was thrown.
   * @param details - Extra fields.
   */
  error(message: string, error?: unknown, details?: Record<string, unknown>): void
}

/** What `@types/bun` declares for `Bun.serve`, or `never` when it is not installed. */
type BunServe = typeof globalThis extends { Bun: { serve(options: infer Options): infer Server } } ? { options: Options, server: Server } : never

/** The parts of `Bun.Server` AsterFlow uses, for projects without `@types/bun`. */
export interface BunServerLike {
  readonly port?: number
  readonly hostname?: string
  readonly url: URL
  upgrade(request: globalThis.Request, options?: { data?: unknown, headers?: Record<string, string> }): boolean
  requestIP(request: globalThis.Request): { address: string, port: number, family: string } | null
  stop(force?: boolean): Promise<void>
}

/** Socket handlers of `Bun.serve({ websocket })`, for projects without `@types/bun`. */
export interface BunSocketLike {
  message(ws: never, message: string | Buffer): unknown
}

/** `Bun.Server` when `@types/bun` is installed, else `BunServerLike`: the public types never need Bun's typings. */
export type BunServer = [BunServe] extends [never] ? BunServerLike : BunServe['server']

/** `Bun.WebSocketHandler` when `@types/bun` is installed, else `BunSocketLike`. */
export type BunSocket = [BunServe] extends [never] ? BunSocketLike : NonNullable<BunServe['options'] extends { websocket?: infer Socket } ? Socket : never>

/** Socket handlers whose `ws.data` is `Data` (what the upgrade passed to `server.upgrade(raw, { data })`). */
export type BunSocketOf<Data> = {
  [K in keyof BunSocket]: BunSocket[K] extends ((ws: never, ...rest: infer Rest) => infer Result) | undefined
    ? (ws: Omit<Parameters<NonNullable<BunSocket['message']>>[0], 'data'> & { data: Data }, ...rest: Rest) => Result
    : BunSocket[K]
}

/** Options of `app.listen()`, the same on every runtime. */
export interface ListenOptions {
  /** TCP port; `0` picks a free one (read it back from `app.server`). Default: `3000`. */
  port?: number
  /** Interface to bind, such as `'127.0.0.1'`. Default: every interface. */
  hostname?: string
}

/** Native server of each runtime, exposed as `app.server` after `listen()`. */
export interface ServerMap {
  [Runtime.Bun]: BunServer
  [Runtime.Node]: HttpServer
}

/** Options of `app.close()`. */
export interface CloseOptions {
  /**
   * Also closes the active connections (keep-alive, in-flight requests and
   * sockets upgraded to WebSocket), without waiting for them. Without `force`, the
   * server waits for in-flight requests and open WebSockets: close them
   * gracefully in the plugin `beforeClose`.
   */
  force?: boolean
  /**
   * Maximum time (ms) of the graceful close; when it runs out, the remaining
   * connections (in-flight requests, SSE, slow downloads, WebSockets) are
   * closed as with `force`.
   *
   * Defaults to **3000 ms** on every runtime (`DEFAULT_GRACE_MS`); `Infinity`
   * waits without a limit. After the deadline, Bun waits at most another 1000 ms
   * for handlers that never settle. In test teardown, pass a small value
   * (e.g. `close({ graceMs: 500 })`).
   */
  graceMs?: number
}

/** Running server, stored by `listen()` in `adapter.handle`. */
export interface ServerHandle {
  /** Native server of the runtime. */
  server: ServerMap[Runtime]
  /** Stops the server; resolves when it finished closing. */
  stop(options: CloseOptions): Promise<void>
}

/** Upgrade request on Node (`'upgrade'` event of `http.Server`). */
export interface NodeUpgradeContext {
  /** Always `Runtime.Node`. */
  runtime: Runtime.Node
  /** Request built with the app's effective `Request` class (mixins). */
  request: Request<Runtime.Node>
  /** Raw HTTP request of the `'upgrade'` event. */
  raw: IncomingMessage
  /** Raw TCP socket of the upgrade. */
  socket: Duplex
  /** First packet of the upgraded stream. */
  head: Buffer
  /** HTTP server that emitted the upgrade. */
  server: HttpServer
}

/** Upgrade request on Bun: the handler calls `server.upgrade(raw, { data })`. */
export interface BunUpgradeContext {
  /** Always `Runtime.Bun`. */
  runtime: Runtime.Bun
  /** AsterFlow request created from `raw`. */
  request: Request<Runtime.Bun>
  /** Native `Request` received by Bun's `fetch`. */
  raw: globalThis.Request
  /** Bun server that received the request. */
  server: BunServer
}

/** Upgrade context of each runtime. */
export interface UpgradeContextMap {
  [Runtime.Bun]: BunUpgradeContext
  [Runtime.Node]: NodeUpgradeContext
}

/** Context of an upgrade request, discriminated by `runtime`. */
export type UpgradeContext<Type extends Runtime = Runtime> = UpgradeContextMap[Type]

/**
 * Upgrade handler registered with `app.adapter.onUpgrade()`. Returns `true` when it
 * took over the request; the first `true` ends the search. With no `true`,
 * Node answers 426 and closes the socket, and Bun goes on to normal routing.
 */
export type UpgradeHandler = (context: UpgradeContext) => boolean | Promise<boolean>
