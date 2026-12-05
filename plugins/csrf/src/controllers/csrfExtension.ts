// Runtime half of `.csrf(options)`; the types are in `types/asterflow.d.ts`.
import { extend, augment, type MethodClass } from '@asterflow/router'
import type { CsrfRouteOptions } from '../types/csrf'

augment('csrf', function (this: MethodClass, options: false | CsrfRouteOptions) {
  // Opting out needs no plugin: there is nothing to skip.
  return extend(this, { csrf: options, ...options !== false && { requiredPlugins: ['csrf'] } })
})
