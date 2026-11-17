// Metade runtime de `.csrf(options)`; os tipos estão em `types/asterflow.d.ts`.
import { MethodClass } from '@asterflow/router'
import type { CsrfRouteOptions } from '../types/csrf'

MethodClass.prototype.csrf = function (this: MethodClass, options: false | CsrfRouteOptions) {
  return this.extend({ csrf: options })
}
