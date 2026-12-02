import type { AsterResponse } from '@asterflow/response'
import type { AnyAsterflow } from 'asterflow'
import type { WebSocketConnection } from '../controllers/WebSocketConnection'
import type { WebSocketRouteMatch } from './websocketRouter'
import type { WebSocketTransport } from './websocketTransport'

/** Accepted route: the match and the params already resolved. */
export type AcceptedRoute = WebSocketRouteMatch & { params: Record<string, unknown> }

/** App seen by the upgrader: the driver (upgrade API) and the routes. */
export type WebSocketApp = Pick<AnyAsterflow, 'driver' | 'matchRoute'>

/** Result of `UpgradeGuards.run`: the refusal, or the context of the route middlewares. */
export type GuardResult = { refusal: AsterResponse } | { refusal?: undefined, context: Record<string, unknown> }

/** `ws.data` on Bun: creates the connection when the socket opens. */
export interface BunSocketData {
  create(transport: WebSocketTransport): WebSocketConnection<Record<string, unknown>, object>
  conn?: WebSocketConnection<Record<string, unknown>, object>
}
