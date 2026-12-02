// Runtime half of `.rateLimit(options | false)`; the types are in `types/rateLimitExtension.d.ts`.
import { RouteInspector, type MethodClass } from '@asterflow/router'
import type { RateLimitOptions } from '../types/rateLimit'
import { RateLimitPolicy } from './RateLimitPolicy'

RouteInspector.addMethod('rateLimit', function (this: MethodClass, options: RateLimitOptions | false) {
  // Invalid options fail at route definition, not on the first request.
  if (options === false) return RouteInspector.extend(this, { rateLimit: false })
  RateLimitPolicy.validateRoute(options)
  return RouteInspector.extend(this, { rateLimit: options, requiredPlugins: ['rate-limit'] })
})
