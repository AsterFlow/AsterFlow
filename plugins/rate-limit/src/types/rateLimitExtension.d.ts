/** @file Module augmentations (`@asterflow/request`, `@asterflow/router`) of the `.rateLimit(...)` extension. */
import type { DefaultMethodProps, MethodProps } from '@asterflow/router'
import type { RateLimitOptions, RateLimitResult } from './rateLimit'

declare module '@asterflow/request' {
  /** Rate limit fields added to the request. */
  interface AsterRequest {
    /** Rate limit result of this request. Absent when the route is not limited. */
    rateLimit?: RateLimitResult
    /**
     * Resets the quota of this request's client (counter of the route policy).
     * Optional: it only exists on requests of an app with the plugin, after `listen()`.
     */
    resetRateLimit?(): Promise<void>
  }
}

declare module '@asterflow/router' {
  /** Route extensions of the builder. */
  interface RouteExtensions {
    /** `.rateLimit(options | false)` on the builder (gone after `.handler(...)`, like the other links). */
    rateLimit?: RateLimitOptions | false
  }

  /** `.rateLimit(...)` link of the method builder. */
  interface MethodClass<
    Props extends MethodProps = DefaultMethodProps
  > {
    /** Replaces the global policy on this route (own counter), or `false` to turn it off. */
    rateLimit(options: RateLimitOptions | false): MethodClass<Props>
  }
}
