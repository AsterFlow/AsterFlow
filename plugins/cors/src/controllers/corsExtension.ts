// Metade runtime de `.cors(options)`; os tipos estão em `types/asterflow.d.ts`.
import { MethodClass } from '@asterflow/router'
import type { CorsRouteOptions } from '../types/cors'

MethodClass.prototype.cors = function (this: MethodClass, options: CorsRouteOptions) {
  return this.extend({ cors: options })
}
