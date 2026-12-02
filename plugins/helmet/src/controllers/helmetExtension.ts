// Runtime half of `.helmet(options)`; the types are in `types/asterflow.d.ts`.
import { RouteInspector, type MethodClass } from '@asterflow/router'
import type { HelmetRouteOptions } from '../types/helmet'

RouteInspector.addMethod('helmet', function (this: MethodClass, options: HelmetRouteOptions) {
  // The shape is checked at route definition (the content, on `listen()`): `.helmet(true)` from untyped JS fails here.
  if (options !== false && (typeof options !== 'object' || options === null || Array.isArray(options))) {
    throw new TypeError('helmet: .helmet() takes false or an options object')
  }
  return RouteInspector.extend(this, { helmet: options })
})
