import type { BunServerSocketLike, NodeSocketLike, NodeTransportListener, WebSocketTransport } from '../types/websocketTransport'

/** Socket of the `ws` package (Node, Express, Fastify), with the heartbeat state. */
export class NodeTransport implements WebSocketTransport {
  /** Answered the last ping (see `Heartbeat`). */
  isAlive = true
  /** Called when the output buffer drains after a `send()` that returned `-1`. */
  onDrain: (() => void) | undefined
  #pending = false

  constructor(readonly socket: NodeSocketLike) {
    socket.on('pong', () => { this.isAlive = true })
  }

  get readyState(): number { return this.socket.readyState }
  get bufferedAmount(): number { return this.socket.bufferedAmount }

  /** `-1` when the message stayed in the buffer (the `drain` comes through the write callback). */
  send(data: string | Uint8Array): number {
    this.socket.send(data, this.#written)
    if (this.socket.bufferedAmount > 0) {
      this.#pending = true
      return -1
    }
    return Math.max(1, typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength)
  }

  close(code: number, reason: string): void { this.socket.close(code, reason) }
  terminate(): void { this.socket.terminate() }
  ping(): void { this.socket.ping() }

  /**
   * Wires the events of the `ws` socket to the connection: messages (text decoded as
   * UTF-8, binary as `Uint8Array`), protocol errors, `drain` and
   * close (`onClose` runs before `handleClose`).
   */
  bind(listener: NodeTransportListener, onClose?: () => void): void {
    this.onDrain = () => listener.handleDrain()
    this.socket.on('message', (raw, isBinary) => {
      const buffer = raw as Buffer
      void listener.handleMessage(isBinary ? new Uint8Array(buffer) : buffer.toString('utf8'), isBinary, buffer.length)
    })
    this.socket.on('error', (err) => listener.handleSocketError(err))
    this.socket.on('close', (code, reason) => {
      onClose?.()
      listener.handleClose(code, reason.toString('utf8'))
    })
  }

  /** Write callback of `ws` (shared, without allocating per send). */
  readonly #written = (): void => {
    if (!this.#pending || this.socket.bufferedAmount > 0) return
    this.#pending = false
    this.onDrain?.()
  }
}

/** Bun's native `ServerWebSocket`. */
export class BunTransport implements WebSocketTransport {
  constructor(readonly socket: BunServerSocketLike) {}

  get readyState(): number { return this.socket.readyState }
  get bufferedAmount(): number { return this.socket.getBufferedAmount() }

  send(data: string | Uint8Array): number { return this.socket.send(data) }
  close(code: number, reason: string): void { this.socket.close(code, reason) }
  terminate(): void { this.socket.terminate() }
}
