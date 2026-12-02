import type { WebSocketConfig } from '../types/websocket'

/** Default configuration of the WebSocket plugin (frozen: cannot be changed globally). */
export const DEFAULT_CONFIG: Readonly<WebSocketConfig> = Object.freeze<WebSocketConfig>({
  origins: undefined,
  allowMissingOrigin: true,
  trustProxy: false,
  protocols: undefined,
  maxPayload: 1024 * 1024,
  heartbeatInterval: 30_000,
  idleTimeout: 120,
  maxBufferedAmount: 1024 * 1024,
  maxQueuedMessages: 1024,
  maxQueuedBytes: 4 * 1024 * 1024,
  backpressure: 'drop',
  closeTimeout: 5_000,
  perMessageDeflate: false,
  invalidMessage: 'close'
})
