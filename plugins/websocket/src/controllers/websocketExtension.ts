// Runtime half of `.ws(options)`; the types are in `types/asterflow.d.ts`.
import { extend, augment, vendor } from '@asterflow/router'
import type { AnyWebSocketRouteOptions } from '../types/websocket'
import { WebSocketValidation } from './WebSocketValidation'

augment('ws', function (options: AnyWebSocketRouteOptions) {
  WebSocketValidation.route(options)
  // Refuses an unsupported schema where the route is declared, not on the first message.
  if (options.schema) vendor(options.schema)
  return extend(this, { ws: options, servedBy: 'websocket' })
})
