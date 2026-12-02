import type { AnySchema } from '@asterflow/router'
import type { WebSocketHub } from '../controllers/WebSocketHub'
import type { AnyWebSocketRouteOptions, WebSocketConfig, WebSocketRequest, WebSocketRouteOptions } from './websocket'
import type { WebSocketTransport } from './websocketTransport'

/** Minimal logger used by the connection (the plugin `PluginLogger`). */
export interface WebSocketLogger {
  error(message: string, error?: unknown): void
  debug?(message: string, details?: Record<string, unknown>): void
}

/** Creation data of a `WebSocketConnection` (transport, request, route and configuration). */
export interface WebSocketConnectionInit<Params extends Record<string, unknown> = Record<string, string>, Data extends object = Record<string, unknown>> {
  transport: WebSocketTransport
  request: WebSocketRequest
  params: Params
  protocol?: string
  data: Data
  route: AnyWebSocketRouteOptions | WebSocketRouteOptions<AnySchema | undefined, Params, Data>
  config: Pick<WebSocketConfig, 'maxPayload' | 'maxBufferedAmount' | 'backpressure' | 'invalidMessage' | 'maxQueuedMessages' | 'maxQueuedBytes'>
  hub: WebSocketHub
  logger?: WebSocketLogger
}
