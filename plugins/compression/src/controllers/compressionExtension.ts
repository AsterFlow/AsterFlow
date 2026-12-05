/** Runtime half of `.compression(options)`; the types are in `types/asterflow.d.ts`. */
import { extend, augment, type MethodClass } from '@asterflow/router'
import type { RouteCompressionOptions } from '../types/compression'
import { Compressor } from './Compressor'

augment('compression', function (this: MethodClass, options: RouteCompressionOptions | false) {
  // Validates at route definition: an invalid level fails at boot, not on every request.
  if (options !== false) Compressor.validateRoute(options)
  return extend(this, { compression: options })
})
