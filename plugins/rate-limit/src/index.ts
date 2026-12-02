import { Plugin } from '@asterflow/plugin'
import * as pkg from '../package.json'
import './controllers/rateLimitExtension'
import { RateLimiter } from './controllers/RateLimiter'
import { RateLimitPolicy } from './controllers/RateLimitPolicy'
import { RateLimitRequestMixin } from './controllers/RateLimitRequestMixin'
import './types/rateLimitExtension.d.ts'
import type {
  RateLimitAlgorithm,
  RateLimitConfig,
  RateLimitHeaderFormat,
  RateLimitMissingKeyMode,
  RateLimitOptions,
  RateLimitProxyHeader,
  RateLimitRequest,
  RateLimitResult,
  RateLimitRoute,
  RateLimitStore
} from './types/rateLimit'

export * from './controllers/MemoryStore'
export * from './controllers/RateLimiter'
export type { MemoryStoreOptions } from './types/memoryStore'
// Imported explicitly (not `export type *`) so the .d.ts names the types instead of `import("./index.ts")`.
export type {
  RateLimitAlgorithm,
  RateLimitConfig,
  RateLimitHeaderFormat,
  RateLimitMissingKeyMode,
  RateLimitOptions,
  RateLimitProxyHeader,
  RateLimitRequest,
  RateLimitResult,
  RateLimitRoute,
  RateLimitStore
}

/**
 * Per-client rate limit (IP or `keyGenerator`). Register it **after**
 * `cors` (the preflight must not spend quota) and **before** `multipart`
 * (a refused request does not pay for body parsing).
 */
export const rateLimitPlugin = Plugin
  .create({ name: 'rate-limit', flatten: false })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  .config<RateLimitConfig>(RateLimitPolicy.DEFAULTS)
  // `request.resetRateLimit()` in the handlers.
  .mixin(RateLimitRequestMixin)
  // One limiter (and one default MemoryStore) per app; an invalid config fails on `listen()`.
  .derive('rateLimiter', (context) => new RateLimiter(context))
  .on('onRequest', ({ request, response, router, context, logger }) => context.rateLimiter.handle({ request, response, router, logger }))
  // Final `onSend`: the headers apply to the response that actually goes out (404, 422, 500, 429, replaced responses).
  .on('onSend', ({ request, response, context }) => context.rateLimiter.applyHeaders(request, response), { final: true })

export default rateLimitPlugin
