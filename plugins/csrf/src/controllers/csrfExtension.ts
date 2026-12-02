// Runtime half of `.csrf(options)`; the types are in `types/asterflow.d.ts`.
import { RouteInspector, type MethodClass } from '@asterflow/router'
import type { CsrfRouteOptions } from '../types/csrf'

RouteInspector.addMethod('csrf', function (this: MethodClass, options: false | CsrfRouteOptions) {
  // Opting out needs no plugin: there is nothing to skip.
  return RouteInspector.extend(this, { csrf: options, ...options !== false && { requiredPlugins: ['csrf'] } })
})
