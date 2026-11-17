// Metade runtime de `.ws(options)`; os tipos estão em `types/asterflow.d.ts`.
import { MethodClass } from '@asterflow/router'
import type { AnyWebSocketRouteOptions } from '../types/websocket'

MethodClass.prototype.ws = function (this: MethodClass, options: object) {
  return this.extend({ ws: options as AnyWebSocketRouteOptions })
}
