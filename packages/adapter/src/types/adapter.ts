import { Runtime, type Request } from '@asterflow/request'
import type { AsterResponse} from '@asterflow/response'
import type { Server as BunServer } from 'bun'
import type { Express } from 'express'
import type { IncomingMessage, Server as HttpServer } from 'http'
import type { Duplex } from 'stream'
import type { Adapter } from '../controllers/Adapter'
import type { BunListenArgs } from './bun'
import type { NodeRuntime } from './nodeServer'
import type { ExpressListenArgs } from './express'
import type { FastifyListenArgs } from './fastify'
import type { NodeListenArgs } from './node'

/**
 * Structural (no dependency on `@asterflow/plugin`): `ClassRegistry` satisfies it.
 * `C extends object` (rather than a constructor) keeps the class generics during inference.
 */
export interface ClassResolver { get<C extends object>(base: C): C }

export { Runtime }

/** `listen()` arguments of each runtime. */
export interface ListenParams {
  [Runtime.Bun]: BunListenArgs
  [Runtime.Fastify]: FastifyListenArgs
  [Runtime.Express]: [app: Express, ...args: ExpressListenArgs]
  [Runtime.Node]: NodeListenArgs
}

/** Union of adapters of any runtime. */
export type AnyAdapter = 
  | Adapter<Runtime.Bun>
  | Adapter<Runtime.Express>
  | Adapter<Runtime.Node>
  | Adapter<Runtime.Fastify>

/** Construction options of an `Adapter` for the runtime `Type`. */
export type OptionsDriver<Type extends Runtime> = {
  /** Target runtime of the adapter. */
  runtime: Type
  /** Starts the native server with the runtime arguments. */
  listen: (...params: ListenParams[Type]) => void | Promise<void>
  /** Optional handler called on every request. */
  onRequest?: (
    request: Request<Type>,
    response?: AsterResponse
  ) => AsterResponse | Promise<AsterResponse>
}

/** What an app sets on its copy of the adapter (`Adapter.clone()`). */
export type AdapterSettings<Type extends Runtime> = Partial<Pick<Adapter<Type>, 'logger' | 'classes' | 'limits' | 'onRequest' | 'onSend' | 'onFinal'>>

/** Native server of each runtime, exposed as `adapter.server` after `listen()`. */
export interface ServerMap {
  [Runtime.Bun]: BunServer<unknown>
  [Runtime.Express]: HttpServer
  [Runtime.Fastify]: HttpServer
  [Runtime.Node]: HttpServer
}

/** Options of `adapter.close()`/`app.close()`. */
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
   * Defaults to **3000 ms** on every adapter (`DEFAULT_GRACE_MS`); `Infinity`
   * waits without a limit. After the deadline, Bun waits at most another 1000 ms
   * for handlers that never settle. In test teardown, pass a small value
   * (e.g. `close({ graceMs: 500 })`).
   */
  graceMs?: number
}

/** Running server, stored by each adapter's `listen()` in `adapter.handle`. */
export interface ServerHandle<Type extends Runtime = Runtime> {
  /** Native server of the runtime. */
  server: ServerMap[Type]
  /** Stops the server; resolves when it finished closing. */
  stop(options: CloseOptions): Promise<void>
}

/** Upgrade request on Node, Express and Fastify (`'upgrade'` event of `http.Server`). */
export interface NodeUpgradeContext<Type extends NodeRuntime = Runtime.Node> {
  /** Runtime that received the upgrade. */
  runtime: Type
  /** Created with `createNodeRequest` and the app's effective `Request` class (mixins). */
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
  server: BunServer<unknown>
}

/** Upgrade context of each runtime. */
export interface UpgradeContextMap {
  [Runtime.Bun]: BunUpgradeContext
  [Runtime.Express]: NodeUpgradeContext<Runtime.Express>
  [Runtime.Fastify]: NodeUpgradeContext<Runtime.Fastify>
  [Runtime.Node]: NodeUpgradeContext<Runtime.Node>
}

/** Context of an upgrade request, discriminated by `runtime`. */
export type UpgradeContext<Type extends Runtime = Runtime> = UpgradeContextMap[Type]

/**
 * Upgrade handler registered with `adapter.onUpgrade()`. Returns `true` when it
 * took over the request; the first `true` ends the search. With no `true`,
 * Node answers 426 and closes the socket, and Bun goes on to normal routing.
 */
export type UpgradeHandler<Type extends Runtime = Runtime> = (context: UpgradeContext<Type>) => boolean | Promise<boolean>

/** Default adapter of each runtime. */
export type AdapterMap = { [K in Runtime]: Adapter<K> }
