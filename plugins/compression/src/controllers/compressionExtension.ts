/** Runtime half of `.compression(options)`; the types are in `types/asterflow.d.ts`. */
import { RouteInspector, type MethodClass } from '@asterflow/router'
import type { RouteCompressionOptions } from '../types/compression'
import { Compressor } from './Compressor'

RouteInspector.addMethod('compression', function (this: MethodClass, options: RouteCompressionOptions | false) {
  // Validates at route definition: an invalid level fails at boot, not on every request.
  if (options !== false) Compressor.validateRoute(options)
  return RouteInspector.extend(this, { compression: options })
})
