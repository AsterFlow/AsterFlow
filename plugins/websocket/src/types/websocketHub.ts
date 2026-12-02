import type { WebSocketConnection } from '../controllers/WebSocketConnection'

/** Any hub connection (params and data erased). */
export type AnyWebSocketConnection = WebSocketConnection<Record<string, unknown>, object>
