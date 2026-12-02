// Runtime half of `.auth(options)`; the types (user generic and `optional`) are in `types/asterflow.d.ts`.
import { JWTScope } from '@asterflow/jwt'
import { RouteInspector, type MethodClass } from '@asterflow/router'
import type { AuthRouteOptions } from '../types/auth'

RouteInspector.addMethod('auth', function (this: MethodClass, options: AuthRouteOptions<never> = {}) {
  // An invalid scope is a programming error: it fails at route definition.
  JWTScope.assertValid(options.scopes ?? [])
  return RouteInspector.extend(this, { auth: options, requiredPlugins: ['auth'] })
})
