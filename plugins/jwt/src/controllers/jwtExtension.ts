// Runtime half of `.jwt(options)`; the types (payload generics and `optional`) are in `types/asterflow.d.ts`.
import { extend, augment, type MethodClass } from '@asterflow/router'
import type { JWTRouteOptions } from '../types/jwt'
import { JWTScope } from './JWTScope'

augment('jwt', function (this: MethodClass, options: JWTRouteOptions<object> = {}) {
  // An invalid scope is a programming error: it fails at route definition.
  JWTScope.assertValid(options.scopes ?? [])
  return extend(this, { jwt: options, requiredPlugins: ['jwt'] })
})
