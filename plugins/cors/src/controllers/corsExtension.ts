/** Runtime half of `.cors(options)`; the types are in `types/corsExtension.d.ts`. */
import { RouteInspector, type MethodClass } from '@asterflow/router'
import type { CorsRouteOptions } from '../types/cors'

RouteInspector.addMethod('cors', function (this: MethodClass, options: CorsRouteOptions) {
  return RouteInspector.extend(this, { cors: options })
})
