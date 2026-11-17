import { randomUUID } from 'node:crypto'
import type { AnySchema } from '@asterflow/router'
import {
  type AnyWebSocketRouteOptions,
  type WebSocketConfig,
  type WebSocketMessageData,
  type WebSocketRouteOptions,
  type WebSocketOutgoing,
  type WebSocketRequest,
  type WebSocketSendStatus
} from '../types/websocket'
import { HubInternal, type WebSocketHub } from './WebSocketHub'
import { WebSocketCloseCode, WebSocketMessage } from './WebSocketMessage'
import type { WebSocketTransport } from './WebSocketTransport'

/** Logger mínimo usado pela conexão (o `PluginLogger` do plugin). */
export interface WebSocketLogger {
  error(message: string, error?: unknown): void
  debug?(message: string, details?: Record<string, unknown>): void
}

export interface WebSocketConnectionInit<Params extends Record<string, unknown> = Record<string, string>, Data extends object = Record<string, unknown>> {
  transport: WebSocketTransport
  request: WebSocketRequest
  params: Params
  protocol?: string
  data: Data
  route: AnyWebSocketRouteOptions | WebSocketRouteOptions<AnySchema | undefined, Params, Data>
  config: Pick<WebSocketConfig, 'maxPayload' | 'maxBufferedAmount' | 'backpressure' | 'invalidMessage' | 'maxQueuedMessages'>
  hub: WebSocketHub
  logger?: WebSocketLogger
}

/**
 * Uma conexão WebSocket aceita, igual em todos os runtimes. Os métodos
 * `handle*` são chamados pelo runtime (eventos do socket), não pela aplicação.
 *
 * `open` e `message` rodam em fila: cada mensagem só é processada depois de
 * `open` (inclusive assíncrono) e da mensagem anterior terminarem. A fila tem
 * limite (`maxQueuedMessages`; acima dele fecha com 1008). Mensagens ainda na
 * fila são descartadas quando a conexão fecha ou quando `open` falha: `message`
 * nunca roda depois de `close` nem após um `open` que lançou.
 */
export class WebSocketConnection<Params extends Record<string, unknown> = Record<string, string>, Data extends object = Record<string, unknown>> {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3

  readonly id: string = randomUUID()
  readonly request: WebSocketRequest
  readonly params: Params
  readonly protocol: string
  /** Dados da conexão (inicialmente o objeto devolvido pelo hook `upgrade`). */
  data: Data
  /** Resolve quando a conexão fecha. */
  readonly closed: Promise<void>

  readonly #transport: WebSocketTransport
  readonly #route: WebSocketRouteOptions<AnySchema | undefined, Params, Data>
  readonly #config: WebSocketConnectionInit<Params, Data>['config']
  readonly #hub: WebSocketHub
  readonly #logger?: WebSocketLogger
  /** Limite da rota quando mais estrito que o do plugin (o transporte já aplica o do plugin). */
  readonly #maxPayload: number | undefined
  #queue: Promise<void> = Promise.resolve()
  #finished = false
  /** Um handler da fila lançou: o resto da fila é descartado. */
  #failed = false
  /** Mensagens recebidas e ainda não processadas. */
  #pending = 0
  #resolveClosed!: () => void

  constructor(init: WebSocketConnectionInit<Params, Data>) {
    this.#transport = init.transport
    this.request = init.request
    this.params = init.params
    this.protocol = init.protocol ?? ''
    this.data = init.data
    // Opções apagadas (`route.extensions.ws`) tratadas com os tipos desta conexão
    this.#route = init.route as WebSocketRouteOptions<AnySchema | undefined, Params, Data>
    this.#config = init.config
    this.#hub = init.hub
    this.#logger = init.logger
    const routeLimit = init.route.maxPayload
    this.#maxPayload = routeLimit !== undefined && routeLimit < init.config.maxPayload ? routeLimit : undefined
    this.closed = new Promise((resolve) => { this.#resolveClosed = resolve })
  }

  get readyState(): 0 | 1 | 2 | 3 {
    return (this.#finished ? WebSocketConnection.CLOSED : this.#transport.readyState) as 0 | 1 | 2 | 3
  }

  get bufferedAmount(): number { return this.#transport.bufferedAmount }

  /** Mensagens recebidas aguardando na fila. */
  get pendingMessages(): number { return this.#pending }

  /** Salas em que a conexão está (derivado do hub). */
  get rooms(): ReadonlySet<string> { return this.#hub.roomsOf(this) }

  /**
   * Envia texto, binário ou JSON (demais valores). Com o buffer de saída acima
   * de `maxBufferedAmount`, descarta (`dropped`) ou fecha com 1008, conforme
   * `backpressure`. Nunca lança por socket fechado: devolve `closed`.
   */
  send(data: WebSocketOutgoing): WebSocketSendStatus {
    if (this.readyState !== WebSocketConnection.OPEN) return 'closed'
    if (this.#transport.bufferedAmount > this.#config.maxBufferedAmount) {
      if (this.#config.backpressure === 'close') this.close(WebSocketCloseCode.POLICY_VIOLATION, 'Backpressure limit exceeded')
      return 'dropped'
    }
    const result = this.#transport.send(WebSocketMessage.serialize(data))
    if (result === 0) return 'dropped'
    return result < 0 ? 'queued' : 'sent'
  }

  /** Envia `value` sempre como JSON (inclusive strings). */
  json(value: unknown): WebSocketSendStatus {
    return this.send(JSON.stringify(value))
  }

  /**
   * Inicia o fechamento. Códigos proibidos (1004-1006, 1015, fora da faixa)
   * lançam `RangeError`; o motivo é cortado em 123 bytes.
   */
  close(code: number = WebSocketCloseCode.NORMAL, reason = ''): void {
    WebSocketCloseCode.assert(code)
    if (this.readyState >= WebSocketConnection.CLOSING) return
    this.#transport.close(code, WebSocketCloseCode.truncateReason(reason))
  }

  /** Derruba o socket sem handshake de fechamento. */
  terminate(): void {
    if (!this.#finished) this.#transport.terminate()
  }

  join(room: string): this {
    if (!this.#finished) this.#hub[HubInternal.join](this, room)
    return this
  }

  leave(room: string): this {
    this.#hub[HubInternal.leave](this, room)
    return this
  }

  /** Envia para a sala; devolve quantas conexões receberam. */
  publish(room: string, data: WebSocketOutgoing, options: { exceptSelf?: boolean } = {}): number {
    return this.#hub.room(room).send(data, options.exceptSelf ? { except: this } : {})
  }

  /** Runtime: o socket abriu. As mensagens esperam este `open` terminar. */
  handleOpen(): Promise<void> {
    this.#hub[HubInternal.add](this)
    this.#queue = this.#queue.then(() => this.#run(() => this.#route.open?.(this)))
    return this.#queue
  }

  /**
   * Runtime: chegou uma mensagem (texto como `string` ou `Uint8Array` com
   * `isBinary`). `size` é o tamanho em bytes, quando o transporte já o sabe.
   * Entra na fila: só roda após `open` e as mensagens anteriores.
   */
  handleMessage(raw: string | Uint8Array, isBinary: boolean, size?: number): Promise<void> {
    if (this.#finished || this.#failed) return this.#queue
    if (this.#pending >= this.#config.maxQueuedMessages) {
      this.close(WebSocketCloseCode.POLICY_VIOLATION, 'Too many pending messages')
      return this.#queue
    }
    this.#pending++
    this.#queue = this.#queue.then(async () => {
      try {
        if (!this.#finished && !this.#failed) await this.#process(raw, isBinary, size)
      } finally {
        this.#pending--
      }
    })
    return this.#queue
  }

  /** Runtime: o buffer de saída esvaziou. */
  handleDrain(): void {
    this.#guard(() => this.#route.drain?.(this))
  }

  /** Runtime: o socket fechou. Idempotente. */
  handleClose(code: number, reason: string): void {
    if (this.#finished) return
    this.#finished = true
    this.#hub[HubInternal.remove](this)
    this.#resolveClosed()
    this.#guard(() => this.#route.close?.(this, code, reason))
  }

  /** Um handler lançou: chama `error` e fecha com 1011. */
  handleError(err: unknown): void {
    const error = err instanceof Error ? err : new Error(String(err))
    this.#logger?.error('WebSocket handler failed', error)
    this.#guard(() => this.#route.error?.(this, error))
    if (this.readyState < WebSocketConnection.CLOSING) this.close(WebSocketCloseCode.INTERNAL_ERROR, 'Internal error')
  }

  async #process(raw: string | Uint8Array, isBinary: boolean, size: number | undefined): Promise<void> {
    const parsed = WebSocketMessage.parse(raw, isBinary, { schema: this.#route.schema, maxPayload: this.#maxPayload, size })
    if (!parsed.ok) {
      if (parsed.cause !== undefined) this.#logger?.debug?.('WebSocket message rejected by schema', { Error: parsed.cause })
      if (parsed.code === WebSocketCloseCode.INVALID_PAYLOAD && this.#config.invalidMessage === 'error') {
        this.json({ error: 'INVALID_MESSAGE', message: parsed.message, ...(parsed.issues ? { issues: parsed.issues } : {}) })
      } else {
        this.close(parsed.code, parsed.message)
      }
      return
    }
    await this.#run(() => this.#route.message?.(this, parsed.data as WebSocketMessageData<AnySchema | undefined>))
  }

  async #run(fn: () => void | Promise<void>): Promise<void> {
    try {
      await fn()
    } catch (err) {
      this.#failed = true
      this.handleError(err)
    }
  }

  #guard(fn: () => void): void {
    try {
      fn()
    } catch (err) {
      this.#logger?.error('WebSocket handler failed', err)
    }
  }
}
