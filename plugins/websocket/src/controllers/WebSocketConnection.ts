import { randomUUID } from 'node:crypto'
import type { AnySchema } from '@asterflow/router'
import type {
  WebSocketMessageData,
  WebSocketRouteOptions,
  WebSocketOutgoing,
  WebSocketRequest,
  WebSocketSendStatus
} from '../types/websocket'
import type { WebSocketConnectionInit, WebSocketLogger } from '../types/websocketConnection'
import { HubInternal, type WebSocketHub } from './WebSocketHub'
import { WebSocketCloseCode, WebSocketMessage } from './WebSocketMessage'
import type { WebSocketTransport } from '../types/websocketTransport'

/**
 * An accepted WebSocket connection, the same on every runtime. The
 * `handle*` methods are called by the runtime (socket events), not by the application.
 *
 * `open` and `message` run in order: each message is only processed after
 * `open` (even async) and the previous message finished. With nothing pending
 * it runs synchronously, otherwise it waits in a queue. The queue is
 * bounded (`maxQueuedMessages` and `maxQueuedBytes`; above them closes with 1008). Messages still in the
 * queue are dropped when the connection closes or when `open` fails: `message`
 * never runs after `close` nor after an `open` that threw.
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
  /** Connection data (initially the object returned by the `upgrade` hook). */
  data: Data
  /** Resolves when the connection closes. */
  readonly closed: Promise<void>

  readonly #transport: WebSocketTransport
  readonly #route: WebSocketRouteOptions<AnySchema | undefined, Params, Data>
  readonly #config: WebSocketConnectionInit<Params, Data>['config']
  readonly #hub: WebSocketHub
  readonly #logger?: WebSocketLogger
  /** Route limit when stricter than the plugin one (the transport already applies the plugin one). */
  readonly #maxPayload: number | undefined
  #queue: Promise<void> = Promise.resolve()
  /** Message running outside the queue; queued ones wait for it. */
  #active: Promise<void> | undefined
  /** `open` finished: from here on a message may skip an empty queue. */
  #opened = false
  #finished = false
  /** A queue handler threw: the rest of the queue is dropped. */
  #failed = false
  /** Messages received and not processed yet. */
  #pending = 0
  /** Bytes of the pending messages. */
  #pendingBytes = 0
  /** The queue overflowed: what still arrives before the close is dropped. */
  #overflowed = false
  #resolveClosed!: () => void

  constructor(init: WebSocketConnectionInit<Params, Data>) {
    this.#transport = init.transport
    this.request = init.request
    this.params = init.params
    this.protocol = init.protocol ?? ''
    this.data = init.data
    // Erased options (`RouteInspector.inspect(route).extensions.ws`) handled with the types of this connection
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

  /** Received messages waiting in the queue. */
  get pendingMessages(): number { return this.#pending }

  /** Rooms the connection is in (derived from the hub). */
  get rooms(): ReadonlySet<string> { return this.#hub.roomsOf(this) }

  /**
   * Sends text, binary or JSON (other values). With the output buffer above
   * `maxBufferedAmount`, drops (`dropped`) or closes with 1008, according to
   * `backpressure`. Never throws on a closed socket: returns `closed`.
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

  /** Always sends `value` as JSON (including strings). */
  json(value: unknown): WebSocketSendStatus {
    return this.send(JSON.stringify(value))
  }

  /**
   * Starts the close. Forbidden codes (1004-1006, 1015, out of range)
   * throw `RangeError`; the reason is cut at 123 bytes.
   */
  close(code: number = WebSocketCloseCode.NORMAL, reason = ''): void {
    WebSocketCloseCode.assert(code)
    if (this.readyState >= WebSocketConnection.CLOSING) return
    this.#transport.close(code, WebSocketCloseCode.truncateReason(reason))
  }

  /** Drops the socket without a closing handshake. */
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

  /** Sends to the room; returns how many connections received it. */
  publish(room: string, data: WebSocketOutgoing, options: { exceptSelf?: boolean } = {}): number {
    return this.#hub.room(room).send(data, options.exceptSelf ? { except: this } : {})
  }

  /** Runtime: the socket opened. Messages wait for this `open` to finish. */
  handleOpen(): Promise<void> {
    this.#hub[HubInternal.add](this)
    this.#queue = this.#queue.then(async () => {
      await this.#run(() => this.#route.open?.(this))
      this.#opened = true
    })
    return this.#queue
  }

  /**
   * Runtime: a message arrived (text as a `string` or a `Uint8Array` with
   * `isBinary`). `size` is the size in bytes, when the transport already knows it.
   * Only runs after `open` and the previous messages: right away when none is
   * pending (no `Promise` is created for a synchronous handler), else in the queue.
   *
   * @returns Settles once the message was processed.
   */
  handleMessage(raw: string | Uint8Array, isBinary: boolean, size?: number): Promise<void> {
    if (this.#finished || this.#failed || this.#overflowed) return this.#queue
    const bytes = size ?? (typeof raw === 'string' ? Buffer.byteLength(raw) : raw.byteLength)
    if (this.#pending >= this.#config.maxQueuedMessages || (this.#pending > 0 && this.#pendingBytes + bytes > this.#config.maxQueuedBytes)) {
      this.#overflowed = true
      this.close(WebSocketCloseCode.POLICY_VIOLATION, 'Too many pending messages')
      return this.#queue
    }
    this.#pending++
    this.#pendingBytes += bytes
    if (this.#opened && this.#pending === 1) {
      const running = this.#run(() => this.#process(raw, isBinary, bytes))
      if (!running) {
        this.#settle(bytes)
        return this.#queue
      }
      this.#active = running.finally(() => {
        this.#active = undefined
        this.#settle(bytes)
      })
      return this.#active
    }
    this.#queue = this.#queue.then(async () => {
      try {
        if (this.#active) await this.#active
        if (!this.#finished && !this.#failed) await this.#run(() => this.#process(raw, isBinary, bytes))
      } finally {
        this.#settle(bytes)
      }
    })
    return this.#queue
  }

  /** Runtime: the output buffer drained. */
  handleDrain(): void {
    this.#guard(() => this.#route.drain?.(this))
  }

  /** Runtime: the socket closed. Idempotent. */
  handleClose(code: number, reason: string): void {
    if (this.#finished) return
    this.#finished = true
    this.#hub[HubInternal.remove](this)
    this.#resolveClosed()
    this.#guard(() => this.#route.close?.(this, code, reason))
  }

  /** A handler threw: calls `error` and closes with 1011. */
  handleError(err: unknown): void {
    const error = err instanceof Error ? err : new Error(String(err))
    this.#logger?.error('WebSocket handler failed', error)
    this.#guard(() => this.#route.error?.(this, error))
    if (this.readyState < WebSocketConnection.CLOSING) this.close(WebSocketCloseCode.INTERNAL_ERROR, 'Internal error')
  }

  /**
   * Runtime: the client broke the protocol (invalid UTF-8, a frame over the limit...) and
   * the socket is closing by itself. Not a fault of the application: logged as debug.
   */
  handleSocketError(error: Error): void {
    this.#logger?.debug?.('WebSocket client error', { reason: error.message })
    this.#guard(() => this.#route.error?.(this, error))
  }

  /** A pending message was processed or dropped. */
  #settle(bytes: number): void {
    this.#pending--
    this.#pendingBytes -= bytes
  }

  /**
   * Parses a message and hands it to the route, or refuses it.
   *
   * @returns What the route handler returned.
   */
  #process(raw: string | Uint8Array, isBinary: boolean, size: number): void | Promise<void> {
    const parsed = WebSocketMessage.parse(raw, isBinary, { schema: this.#route.schema, maxPayload: this.#maxPayload, size })
    if (!parsed.ok) {
      if (parsed.issues) this.#logger?.debug?.('WebSocket message rejected by schema', { issues: parsed.issues })
      if (parsed.code === WebSocketCloseCode.INVALID_PAYLOAD && this.#config.invalidMessage === 'error') {
        this.json({ error: 'INVALID_MESSAGE', message: parsed.message, ...(parsed.issues ? { issues: parsed.issues } : {}) })
      } else {
        this.close(parsed.code, parsed.message)
      }
      return
    }
    return this.#route.message?.(this, parsed.data as WebSocketMessageData<AnySchema | undefined>)
  }

  /**
   * Runs a queue handler; a throw or rejection fails the connection.
   *
   * @returns A `Promise` only when the handler is asynchronous.
   */
  #run(fn: () => void | Promise<void>): Promise<void> | undefined {
    try {
      const result = fn()
      // A handler may return any value where `void` is expected: only a thenable is waited for.
      if (typeof (result as PromiseLike<void> | undefined)?.then !== 'function') return undefined
      return Promise.resolve(result).catch((err: unknown) => this.#fail(err))
    } catch (err) {
      this.#fail(err)
      return undefined
    }
  }

  /** Drops the rest of the queue and reports the handler error. */
  #fail(err: unknown): void {
    this.#failed = true
    this.handleError(err)
  }

  /** Runs a hook that cannot fail the connection: a throw or a rejection is only logged. */
  #guard(fn: () => void | Promise<void>): void {
    const report = (err: unknown) => { this.#logger?.error('WebSocket handler failed', err) }
    try {
      const result = fn() as PromiseLike<void> | undefined
      if (typeof result?.then === 'function') result.then(undefined, report)
    } catch (err) {
      report(err)
    }
  }
}
