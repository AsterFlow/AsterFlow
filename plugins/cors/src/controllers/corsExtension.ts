/** Runtime half of `.cors(options)`; the types are in `types/corsExtension.d.ts`. */
import { extend, augment, type MethodClass } from '@asterflow/router'
import type { CorsRouteOptions } from '../types/cors'

augment('cors', function (this: MethodClass, options: CorsRouteOptions) {
  return extend(this, { cors: options })
})
