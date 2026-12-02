import type { AnyAsterflow, RouteMatch } from 'asterflow'
import type { AnyWebSocketRouteOptions } from './websocket'

/** Core `RouteMatch` (`app.matchRoute`), with the params as the request exposes them. */
export type WebSocketCoreMatch = RouteMatch<NonNullable<ReturnType<AnyAsterflow['matchRoute']>>['entry'], Record<string, unknown>>

/** `.ws()` route matched by the `WebSocketRouter`: the core match and the route options. */
export interface WebSocketRouteMatch {
  match: WebSocketCoreMatch
  options: AnyWebSocketRouteOptions
}
