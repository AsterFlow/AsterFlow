import type { Adapter, BunUpgradeContext, Runtime, UpgradeContext } from '@asterflow/adapter'
import { AsterResponse } from '@asterflow/response'
import { WebSocketServer } from 'ws'
import type { WebSocketConfig, WebSocketRequest } from '../types/websocket'
import { Heartbeat } from './Heartbeat'
import { RawResponse } from './RawResponse'
import { UpgradeGuards } from './UpgradeGuards'
import { WebSocketConnection } from './WebSocketConnection'
import { WebSocketError } from './WebSocketError'
import { HeaderValue, WebSocketHandshake } from './WebSocketHandshake'
import type { WebSocketHub } from './WebSocketHub'
import { WebSocketRouter } from './WebSocketRouter'
import type { WebSocketLogger } from '../types/websocketConnection'
import type { WebSocketRouteMatch } from '../types/websocketRouter'
import type { AcceptedRoute, BunSocketData, WebSocketApp } from '../types/websocketUpgrader'
import type { BunServerSocketLike, WebSocketTransport } from '../types/websocketTransport'
import { BunTransport, NodeTransport } from './WebSocketTransport'

/**
 * `websocket` handlers of the `Bun.serve` of an upgrader. Registered per app with
 * `upgrades.replaceBunWebSocket()` in `start()` and removed with
 * `clearBunWebSocket()` in `stop()`. The options are getters read by
 * `Bun.serve` on every `listen()`.
 */
export class BunSocketHandler {
  readonly sendPings = true

  constructor(readonly current: WebSocketUpgrader) {}

  get maxPayloadLength(): number { return this.current.config.maxPayload }
  get idleTimeout(): number { return this.current.config.idleTimeout }
  get perMessageDeflate(): boolean { return this.current.config.perMessageDeflate }

  open(ws: BunServerSocketLike<BunSocketData>): void {
    const conn = ws.data.create(new BunTransport(ws))
    ws.data.conn = conn
    void conn.handleOpen()
  }

  message(ws: BunServerSocketLike<BunSocketData>, message: string | Uint8Array): void {
    const conn = ws.data.conn
    if (!conn) return
    if (typeof message === 'string') void conn.handleMessage(message, false, Buffer.byteLength(message))
    else void conn.handleMessage(new Uint8Array(message), true, message.byteLength)
  }

  // Bun calls `open` before any other callback; `conn` exists from then on
  drain(ws: BunServerSocketLike<BunSocketData>): void { ws.data.conn?.handleDrain() }
  close(ws: BunServerSocketLike<BunSocketData>, code: number, reason: string): void { ws.data.conn?.handleClose(code, reason) }
}

/**
 * Accepts (or refuses) the WebSocket upgrades of an app. One per app, created in
 * `beforeInitialize` (`start`) and turned off in `onClose` (`stop`).
 */
export class WebSocketUpgrader {
  /** Refusals on Bun, delivered by `onRequest` (the upgrade handler only returns a boolean). */
  static readonly #refusals = new WeakMap<object, AsterResponse>()
  /** Active upgrader of each app (between `beforeInitialize` and `onClose`). */
  static readonly #active = new WeakMap<object, WebSocketUpgrader>()

  readonly heartbeat: Heartbeat
  readonly router: WebSocketRouter
  /** Node: one `WebSocketServer` per effective limit, so `ws` refuses large frames already on read. */
  readonly #servers = new Map<number, WebSocketServer>()
  #off: (() => void) | undefined
  #bunHandler: BunSocketHandler | undefined
  #draining = false

  constructor(
    readonly app: WebSocketApp,
    readonly config: WebSocketConfig,
    readonly hub: WebSocketHub,
    readonly logger?: WebSocketLogger
  ) {
    this.heartbeat = new Heartbeat(config.heartbeatInterval)
    this.router = new WebSocketRouter(app)
  }

  /** Active upgrader of the app, if any. */
  static for(app: WebSocketApp): WebSocketUpgrader | undefined {
    return WebSocketUpgrader.#active.get(app)
  }

  /** Stops the previous upgrader of the app (if any), creates a new one and starts it. */
  static attach(app: WebSocketApp, config: WebSocketConfig, hub: WebSocketHub, logger?: WebSocketLogger): WebSocketUpgrader {
    WebSocketUpgrader.release(app)
    const upgrader = new WebSocketUpgrader(app, config, hub, logger)
    WebSocketUpgrader.#active.set(app, upgrader)
    upgrader.start()
    return upgrader
  }

  /** Stops and forgets the active upgrader of the app. */
  static release(app: WebSocketApp): void {
    WebSocketUpgrader.#active.get(app)?.stop()
    WebSocketUpgrader.#active.delete(app)
  }

  /** Removes and returns the refusal kept for the request (Bun). */
  static takeRefusal(request: object): AsterResponse | undefined {
    const response = WebSocketUpgrader.#refusals.get(request)
    WebSocketUpgrader.#refusals.delete(request)
    return response
  }

  get running(): boolean { return this.#off !== undefined }

  /** Registers the upgrade handler (and, on Bun, the socket handlers). */
  start(): void {
    if (this.#off) return
    this.#off = this.app.driver.onUpgrade((context: UpgradeContext) => this.handle(context))
    if (this.app.driver.runtime === 'bun') {
      this.#bunHandler = new BunSocketHandler(this)
      this.app.driver.upgrades.replaceBunWebSocket(this.#bunHandler)
    } else this.heartbeat.start()
  }

  /** From here on every handshake, also one whose hooks are still running, is refused with 503. */
  drain(): void {
    this.#draining = true
  }

  /** Removes the handlers and closes the native servers. */
  stop(): void {
    this.#off?.()
    this.#off = undefined
    // Only clears if the registered handler is still this upgrader's
    if (this.#bunHandler && this.app.driver.upgrades.bunWebSocket === this.#bunHandler) this.app.driver.upgrades.clearBunWebSocket()
    this.#bunHandler = undefined
    this.heartbeat.stop()
    for (const wss of this.#servers.values()) wss.close()
    this.#servers.clear()
  }

  /** `UpgradeHandler`: `true` when the request was taken over (accepted, or refused on Node). */
  async handle(context: UpgradeContext): Promise<boolean> {
    const request = context.request
    const match = this.router.match(request)
    if (!match) return false
    // As `dispatch()` does: the hooks below may call `request.getOrigin()`.
    request.trustProxy ??= this.app.driver.trustProxy

    let data: object
    let protocols: string[]
    let params: Record<string, unknown>
    try {
      this.assertOpen()
      params = this.router.resolve(match, request)
      const headers: Record<string, string | string[] | undefined> = request.getHeaders()
      protocols = WebSocketHandshake.validate({
        method: request.getMethod(),
        headers,
        httpVersion: context.runtime === 'bun' ? undefined : context.raw.httpVersion
      }).protocols
      const allowed = WebSocketHandshake.checkOrigin(HeaderValue.first(headers.origin), match.options.origins ?? this.config.origins, {
        host: WebSocketHandshake.effectiveHost(headers, this.config.trustProxy),
        request,
        allowMissing: this.config.allowMissingOrigin
      })
      if (!allowed) throw new WebSocketError(403, 'WS_ORIGIN_FORBIDDEN', 'Origin not allowed')
      const guards = await UpgradeGuards.run(this.app, match.match.entry.definition, request)
      if (guards.refusal) return await this.refuse(context, guards.refusal)
      data = await this.authorize(match, request, guards.context)
      this.assertOpen()
    } catch (err) {
      return this.refuse(context, this.toResponse(err))
    }

    const accepted = { ...match, params }
    if (context.runtime === 'bun') return this.acceptBun(context, accepted, data, WebSocketHandshake.selectProtocol(protocols, this.config.protocols))
    this.acceptNode(context, accepted, data)
    return true
  }

  /**
   * Route `upgrade` hook: only `true` or an object (`conn.data`, the same instance)
   * accepts; anything else -> 401 (`WWW-Authenticate: Bearer`), so a hook that forgets to
   * answer lets nobody in. A thrown `WebSocketError` -> its status; another error -> 500.
   */
  private async authorize(match: WebSocketRouteMatch, request: WebSocketRequest, context: Record<string, unknown>): Promise<object> {
    if (!match.options.upgrade) return {}
    let result: unknown
    try {
      result = await match.options.upgrade(request, context)
    } catch (err) {
      if (err instanceof WebSocketError) throw err
      this.logger?.error('WebSocket upgrade hook failed', err)
      throw new WebSocketError(500, 'WS_UPGRADE_FAILED', 'Internal server error')
    }
    if (result === true) return {}
    if (typeof result === 'object' && result !== null) return result
    throw new WebSocketError(401, 'WS_UNAUTHORIZED', 'WebSocket upgrade not authorized', { 'WWW-Authenticate': 'Bearer' })
  }

  /** The app may close while the hooks of a handshake run: no connection may open after `closeAll()`. */
  private assertOpen(): void {
    if (this.#draining || !this.running) throw new WebSocketError(503, 'WS_SHUTTING_DOWN', 'Server shutting down')
  }

  private toResponse(err: unknown): AsterResponse {
    if (!(err instanceof WebSocketError)) this.logger?.error('WebSocket upgrade failed', err)
    const error = err instanceof WebSocketError ? err : new WebSocketError(500, 'WS_UPGRADE_FAILED', 'Internal server error')
    return error.toResponse(new (this.app.driver.classes.get(AsterResponse))())
  }

  /**
   * Answers the handshake with an HTTP response that goes through the `onSend` and `onFinal`
   * hooks, like any other.
   *
   * @returns Whether the request was taken over: on Bun the normal routing delivers the response.
   */
  private async refuse(context: UpgradeContext, response: AsterResponse): Promise<boolean> {
    if (context.runtime === 'bun') {
      WebSocketUpgrader.#refusals.set(context.request, response)
      return false
    }
    const { socket } = context
    // Without a listener, a client reset during the write would be an uncaught exception.
    socket.once('error', () => socket.destroy())
    await (this.app.driver as Adapter<Runtime>).dispatch(context.request, (final) => RawResponse.end(socket, final), response)
    return true
  }

  private connection(transport: WebSocketTransport, match: AcceptedRoute, request: WebSocketRequest, data: object, protocol: string): WebSocketConnection<Record<string, unknown>, object> {
    return new WebSocketConnection<Record<string, unknown>, object>({ transport, request, params: match.params, protocol, data, route: match.options, config: this.config, hub: this.hub, logger: this.logger })
  }

  /** `WebSocketServer` (noServer) of the effective route limit; `ws` negotiates the subprotocol. */
  private server(maxPayload: number): WebSocketServer {
    let wss = this.#servers.get(maxPayload)
    if (!wss) {
      wss = new WebSocketServer({
        noServer: true,
        maxPayload,
        perMessageDeflate: this.config.perMessageDeflate,
        handleProtocols: (protocols) => WebSocketHandshake.selectProtocol(protocols, this.config.protocols) ?? false
      })
      this.#servers.set(maxPayload, wss)
    }
    return wss
  }

  private acceptNode(context: Exclude<UpgradeContext, BunUpgradeContext>, match: AcceptedRoute, data: object): void {
    const limit = Math.min(match.options.maxPayload ?? this.config.maxPayload, this.config.maxPayload)
    this.server(limit).handleUpgrade(context.raw, context.socket, context.head, (socket) => {
      const transport = new NodeTransport(socket)
      const conn = this.connection(transport, match, context.request, data, socket.protocol)
      this.heartbeat.track(transport)
      transport.bind(conn, () => this.heartbeat.untrack(transport))
      void conn.handleOpen()
    })
  }

  private acceptBun(context: BunUpgradeContext, match: AcceptedRoute, data: object, protocol: string | undefined): boolean {
    const socketData: BunSocketData = {
      create: (transport) => this.connection(transport, match, context.request, data, protocol ?? '')
    }
    return context.server.upgrade(context.raw, {
      data: socketData,
      ...(protocol ? { headers: { 'Sec-WebSocket-Protocol': protocol } } : {})
    })
  }
}
