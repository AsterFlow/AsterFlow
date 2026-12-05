// Runtime half of `.auth(options)`; the types (user generic and `optional`) are in `types/asterflow.d.ts`.
import { JWTScope } from '@asterflow/jwt'
import { extend, augment, type MethodClass } from '@asterflow/router'
import type { AuthRouteOptions } from '../types/auth'

augment('auth', function (this: MethodClass, options: AuthRouteOptions<never> = {}) {
  // An invalid scope is a programming error: it fails at route definition.
  JWTScope.assertValid(options.scopes ?? [])
  return extend(this, { auth: options, requiredPlugins: ['auth'] })
})
