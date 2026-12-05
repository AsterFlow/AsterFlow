// Runtime half of `.rateLimit(options | false)`; the types are in `types/rateLimitExtension.d.ts`.
import { extend, augment, type MethodClass } from '@asterflow/router'
import type { RateLimitOptions } from '../types/rateLimit'
import { RateLimitPolicy } from './RateLimitPolicy'

augment('rateLimit', function (this: MethodClass, options: RateLimitOptions | false) {
  // Invalid options fail at route definition, not on the first request.
  if (options === false) return extend(this, { rateLimit: false })
  RateLimitPolicy.validateRoute(options)
  return extend(this, { rateLimit: options, requiredPlugins: ['rate-limit'] })
})
