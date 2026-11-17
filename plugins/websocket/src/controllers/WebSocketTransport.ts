import type { RawData } from 'ws'

/**
 * Socket nativo visto pela `WebSocketConnection`. `send` segue a convenção do
 * Bun: `-1` enfileirado (backpressure), `0` descartado, `> 0` bytes enviados.
 */
export interface WebSocketTransport {
  readonly readyState: number
  readonly bufferedAmount: number
  send(data: string | Uint8Array): number
  close(code: number, reason: string): void
  terminate(): void
}

/**
 * Forma estrutural do `ServerWebSocket` do Bun usada pelo plugin (sem depender
 * dos tipos `bun` nas declarações publicadas).
 */
export interface BunServerSocketLike<Data = unknown> {
  readonly readyState: number
  data: Data
  getBufferedAmount(): number
  send(data: string | Uint8Array): number
  close(code?: number, reason?: string): void
  terminate(): void
}

/** Lado da conexão que recebe os eventos de um `NodeTransport` (ver `bind`). */
export interface NodeTransportListener {
  handleMessage(raw: string | Uint8Array, isBinary: boolean, size?: number): unknown
  handleDrain(): void
  handleError(err: unknown): void
  handleClose(code: number, reason: string): void
}

/**
 * Forma estrutural do `WebSocket` do pacote `ws` usada pelo `NodeTransport`
 * (o `WebSocket` real satisfaz; testes passam fakes tipados).
 */
export interface NodeSocketLike {
  readonly readyState: number
  readonly bufferedAmount: number
  send(data: string | Uint8Array, cb: (err?: Error) => void): void
  close(code?: number, reason?: string): void
  terminate(): void
  ping(): void
  on(event: 'pong', listener: () => void): unknown
  on(event: 'message', listener: (raw: RawData, isBinary: boolean) => void): unknown
  on(event: 'error', listener: (err: Error) => void): unknown
  on(event: 'close', listener: (code: number, reason: Buffer) => void): unknown
}

/** Socket do pacote `ws` (Node, Express, Fastify), com o estado do heartbeat. */
export class NodeTransport implements WebSocketTransport {
  /** Respondeu ao último ping (ver `Heartbeat`). */
  isAlive = true
  /** Chamado quando o buffer de saída esvazia depois de um `send()` que devolveu `-1`. */
  onDrain: (() => void) | undefined
  #pending = false

  constructor(readonly socket: NodeSocketLike) {
    socket.on('pong', () => { this.isAlive = true })
  }

  get readyState(): number { return this.socket.readyState }
  get bufferedAmount(): number { return this.socket.bufferedAmount }

  /** `-1` quando a mensagem ficou no buffer (o `drain` vem pelo callback de escrita). */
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
   * Liga os eventos do socket `ws` à conexão: mensagens (texto decodificado em
   * UTF-8, binário como `Uint8Array`), erros de protocolo, `drain` e
   * fechamento (`onClose` roda antes do `handleClose`).
   */
  bind(listener: NodeTransportListener, onClose?: () => void): void {
    this.onDrain = () => listener.handleDrain()
    this.socket.on('message', (raw, isBinary) => {
      const buffer = raw as Buffer
      void listener.handleMessage(isBinary ? new Uint8Array(buffer) : buffer.toString('utf8'), isBinary, buffer.length)
    })
    this.socket.on('error', (err) => listener.handleError(err))
    this.socket.on('close', (code, reason) => {
      onClose?.()
      listener.handleClose(code, reason.toString('utf8'))
    })
  }

  /** Callback de escrita do `ws` (compartilhado, sem alocar por envio). */
  readonly #written = (): void => {
    if (!this.#pending || this.socket.bufferedAmount > 0) return
    this.#pending = false
    this.onDrain?.()
  }
}

/** `ServerWebSocket` nativo do Bun. */
export class BunTransport implements WebSocketTransport {
  constructor(readonly socket: BunServerSocketLike) {}

  get readyState(): number { return this.socket.readyState }
  get bufferedAmount(): number { return this.socket.getBufferedAmount() }

  send(data: string | Uint8Array): number { return this.socket.send(data) }
  close(code: number, reason: string): void { this.socket.close(code, reason) }
  terminate(): void { this.socket.terminate() }
}
