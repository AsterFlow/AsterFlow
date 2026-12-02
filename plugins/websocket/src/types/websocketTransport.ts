/**
 * Native socket seen by the `WebSocketConnection`. `send` follows Bun's
 * convention: `-1` queued (backpressure), `0` dropped, `> 0` bytes sent.
 */
export interface WebSocketTransport {
  readonly readyState: number
  readonly bufferedAmount: number
  send(data: string | Uint8Array): number
  close(code: number, reason: string): void
  terminate(): void
}

/**
 * Structural shape of Bun's `ServerWebSocket` used by the plugin (without depending
 * on the `bun` types in the published declarations).
 */
export interface BunServerSocketLike<Data = unknown> {
  readonly readyState: number
  data: Data
  getBufferedAmount(): number
  send(data: string | Uint8Array): number
  close(code?: number, reason?: string): void
  terminate(): void
}

/** Connection side that receives the events of a `NodeTransport` (see `bind`). */
export interface NodeTransportListener {
  handleMessage(raw: string | Uint8Array, isBinary: boolean, size?: number): unknown
  handleDrain(): void
  handleSocketError(error: Error): void
  handleClose(code: number, reason: string): void
}

/**
 * Structural shape of the `ws` package `WebSocket` used by `NodeTransport`
 * (the real `WebSocket` satisfies it; tests pass typed fakes).
 */
export interface NodeSocketLike {
  readonly readyState: number
  readonly bufferedAmount: number
  send(data: string | Uint8Array, cb: (err?: Error) => void): void
  close(code?: number, reason?: string): void
  terminate(): void
  ping(): void
  on(event: 'pong', listener: () => void): unknown
  on(event: 'message', listener: (raw: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => void): unknown
  on(event: 'error', listener: (err: Error) => void): unknown
  on(event: 'close', listener: (code: number, reason: Buffer) => void): unknown
}
