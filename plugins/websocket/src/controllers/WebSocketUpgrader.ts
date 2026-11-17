import type { BunUpgradeContext, UpgradeContext } from '@asterflow/adapter'
import type { AnyAsterflow } from 'asterflow'
import { WebSocketServer } from 'ws'
import type { WebSocketConfig, WebSocketRequest } from '../types/websocket'
import { Heartbeat } from './Heartbeat'
import { WebSocketConnection, type WebSocketLogger } from './WebSocketConnection'
import { WebSocketError } from './WebSocketError'
import { HeaderValue, WebSocketHandshake } from './WebSocketHandshake'
import type { WebSocketHub } from './WebSocketHub'
import { WebSocketRouter, type WebSocketRouteMatch } from './WebSocketRouter'
import { BunTransport, NodeTransport, type BunServerSocketLike, type WebSocketTransport } from './WebSocketTransport'

/** Rota aceita: o match e os params já resolvidos. */
type AcceptedRoute = WebSocketRouteMatch & { params: Record<string, unknown> }

/** App visto pelo upgrader: o driver (API de upgrade) e as rotas. */
export type WebSocketApp = Pick<AnyAsterflow, 'driver' | 'matchRoute'>

/** `ws.data` no Bun: cria a conexão quando o socket abre. */
export interface BunSocketData {
  create(transport: WebSocketTransport): WebSocketConnection<Record<string, unknown>, object>
  conn?: WebSocketConnection<Record<string, unknown>, object>
}

/**
 * Handlers `websocket` do `Bun.serve` de um upgrader. Registrado por app com
 * `upgrades.replaceBunWebSocket()` no `start()` e removido com
 * `clearBunWebSocket()` no `stop()`. As opções são getters lidos pelo
 * `Bun.serve` a cada `listen()`.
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

  // O Bun chama `open` antes de qualquer outro callback; `conn` existe a partir daí
  drain(ws: BunServerSocketLike<BunSocketData>): void { ws.data.conn?.handleDrain() }
  close(ws: BunServerSocketLike<BunSocketData>, code: number, reason: string): void { ws.data.conn?.handleClose(code, reason) }
}

/**
 * Aceita (ou recusa) os upgrades WebSocket de um app. Um por app, criado no
 * `beforeInitialize` (`start`) e desligado no `onClose` (`stop`).
 */
export class WebSocketUpgrader {
  /** Recusas no Bun, entregues pelo `onRequest` (o handler de upgrade só devolve boolean). */
  static readonly #rejections = new WeakMap<object, WebSocketError>()
  /** Upgrader ativo de cada app (entre `beforeInitialize` e `onClose`). */
  static readonly #active = new WeakMap<object, WebSocketUpgrader>()

  readonly heartbeat: Heartbeat
  readonly router: WebSocketRouter
  /** Node: um `WebSocketServer` por limite efetivo, para o `ws` recusar frames grandes já na leitura. */
  readonly #servers = new Map<number, WebSocketServer>()
  #off: (() => void) | undefined
  #bunHandler: BunSocketHandler | undefined

  constructor(
    readonly app: WebSocketApp,
    readonly config: WebSocketConfig,
    readonly hub: WebSocketHub,
    readonly logger?: WebSocketLogger
  ) {
    this.heartbeat = new Heartbeat(config.heartbeatInterval)
    this.router = new WebSocketRouter(app)
  }

  /** Upgrader ativo do app, se houver. */
  static for(app: WebSocketApp): WebSocketUpgrader | undefined {
    return WebSocketUpgrader.#active.get(app)
  }

  /** Para o upgrader anterior do app (se houver), cria um novo e o inicia. */
  static attach(app: WebSocketApp, config: WebSocketConfig, hub: WebSocketHub, logger?: WebSocketLogger): WebSocketUpgrader {
    WebSocketUpgrader.release(app)
    const upgrader = new WebSocketUpgrader(app, config, hub, logger)
    WebSocketUpgrader.#active.set(app, upgrader)
    upgrader.start()
    return upgrader
  }

  /** Para e esquece o upgrader ativo do app. */
  static release(app: WebSocketApp): void {
    WebSocketUpgrader.#active.get(app)?.stop()
    WebSocketUpgrader.#active.delete(app)
  }

  /** Remove e devolve a recusa guardada para o pedido (Bun). */
  static takeRejection(request: object): WebSocketError | undefined {
    const error = WebSocketUpgrader.#rejections.get(request)
    WebSocketUpgrader.#rejections.delete(request)
    return error
  }

  get running(): boolean { return this.#off !== undefined }

  /** Registra o handler de upgrade (e, no Bun, os handlers de socket). */
  start(): void {
    if (this.#off) return
    this.#off = this.app.driver.onUpgrade((context: UpgradeContext) => this.handle(context))
    if (this.app.driver.runtime === 'bun') {
      this.#bunHandler = new BunSocketHandler(this)
      this.app.driver.upgrades.replaceBunWebSocket(this.#bunHandler)
    } else this.heartbeat.start()
  }

  stop(): void {
    this.#off?.()
    this.#off = undefined
    // Só limpa se o handler registrado ainda é o deste upgrader
    if (this.#bunHandler && this.app.driver.upgrades.bunWebSocket === this.#bunHandler) this.app.driver.upgrades.clearBunWebSocket()
    this.#bunHandler = undefined
    this.heartbeat.stop()
    for (const wss of this.#servers.values()) wss.close()
    this.#servers.clear()
  }

  /** `UpgradeHandler`: `true` quando o pedido foi assumido (aceito, ou recusado no Node). */
  async handle(context: UpgradeContext): Promise<boolean> {
    const request = context.request
    const match = this.router.match(request)
    if (!match) return false

    let data: object
    let protocols: string[]
    let params: Record<string, unknown>
    try {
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
      data = await this.authorize(match, request)
      // O app pode ter fechado durante o hook `upgrade`: não cria servidor/socket novo
      if (!this.running) throw new WebSocketError(503, 'WS_SHUTTING_DOWN', 'Server shutting down')
    } catch (err) {
      return this.reject(context, err)
    }

    const accepted = { ...match, params }
    if (context.runtime === 'bun') return this.acceptBun(context, accepted, data, WebSocketHandshake.selectProtocol(protocols, this.config.protocols))
    this.acceptNode(context, accepted, data)
    return true
  }

  /**
   * Hook `upgrade` da rota: `false` -> 401 (`WWW-Authenticate: Bearer`);
   * objeto -> `conn.data` (a mesma instância); `WebSocketError` lançado -> o
   * status dele; outro erro -> 500.
   */
  private async authorize(match: WebSocketRouteMatch, request: WebSocketRequest): Promise<object> {
    if (!match.options.upgrade) return {}
    let result: unknown
    try {
      result = await match.options.upgrade(request)
    } catch (err) {
      if (err instanceof WebSocketError) throw err
      this.logger?.error('WebSocket upgrade hook failed', err)
      throw new WebSocketError(500, 'WS_UPGRADE_FAILED', 'Internal server error')
    }
    if (result === false) throw new WebSocketError(401, 'WS_UNAUTHORIZED', 'WebSocket upgrade not authorized', { 'WWW-Authenticate': 'Bearer' })
    return typeof result === 'object' && result !== null ? result : {}
  }

  private reject(context: UpgradeContext, err: unknown): boolean {
    if (!(err instanceof WebSocketError)) this.logger?.error('WebSocket upgrade failed', err)
    const error = err instanceof WebSocketError ? err : new WebSocketError(500, 'WS_UPGRADE_FAILED', 'Internal server error')
    if (context.runtime === 'bun') {
      WebSocketUpgrader.#rejections.set(context.request, error)
      return false
    }
    const { socket } = context
    // Um reset do cliente durante a escrita não pode virar 'error' sem listener
    socket.once('error', () => socket.destroy())
    if (socket.writable) socket.end(error.toRaw(), () => socket.destroy())
    else socket.destroy()
    return true
  }

  private connection(transport: WebSocketTransport, match: AcceptedRoute, request: WebSocketRequest, data: object, protocol: string): WebSocketConnection<Record<string, unknown>, object> {
    return new WebSocketConnection<Record<string, unknown>, object>({ transport, request, params: match.params, protocol, data, route: match.options, config: this.config, hub: this.hub, logger: this.logger })
  }

  /** `WebSocketServer` (noServer) do limite efetivo da rota; o `ws` negocia o subprotocolo. */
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
