/** Data of a valid handshake. */
export interface WebSocketHandshakeInfo {
  key: string
  /** Subprotocols requested by the client, in header order. */
  protocols: string[]
}

/** Minimal view of the request used in the validation (lowercase headers). */
export interface WebSocketHandshakeInput {
  method: string
  headers: Record<string, string | string[] | undefined>
  /** `IncomingMessage.httpVersion` on Node; absent on Bun (always HTTP/1.1). */
  httpVersion?: string
}
