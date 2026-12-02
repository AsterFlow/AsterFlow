// Runtime half of `.ws(options)`; the types are in `types/asterflow.d.ts`.
import { RouteInspector, SchemaValidator } from '@asterflow/router'
import type { AnyWebSocketRouteOptions } from '../types/websocket'
import { WebSocketValidation } from './WebSocketValidation'

RouteInspector.addMethod('ws', function (options: AnyWebSocketRouteOptions) {
  WebSocketValidation.route(options)
  // Refuses an unsupported schema where the route is declared, not on the first message.
  if (options.schema) SchemaValidator.kind(options.schema)
  return RouteInspector.extend(this, { ws: options, servedBy: 'websocket' })
})
