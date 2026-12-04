import type { Match } from '@asterflow/router'
import type { AnyWebSocketRouteOptions } from './websocket'

/** `.ws()` route matched by the `WebSocketRouter`: the core match and the route options. */
export interface WebSocketRouteMatch {
  match: Match
  options: AnyWebSocketRouteOptions
}
