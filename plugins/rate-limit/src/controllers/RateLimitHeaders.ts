import type { AsterResponse } from '@asterflow/response'
import type { RateLimitHeaderOptions, RateLimitHeaderPolicy, RateLimitResult } from '../types/rateLimit'

/**
 * Rate limit headers:
 * - `draft-11` (draft-ietf-httpapi-ratelimit-headers-11): `RateLimit-Policy: "name";q=100;w=60`
 *   and `RateLimit: "name";r=42;t=17`.
 * - `draft-6`: `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`, `RateLimit-Policy: 100;w=60`.
 * - `legacyHeaders`: `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`.
 * - Rejected: `Retry-After` (seconds, >= 1); `t`/`Reset` carry the same value.
 * - `w` is only emitted when the window is a whole number of seconds (the draft allows no fractions).
 *
 * Frozen object (not a static-only class): no implicit constructor that never runs.
 */
export const RateLimitHeaders = Object.freeze({
  apply<Response extends AsterResponse>(
    response: Response,
    result: RateLimitResult,
    policy: RateLimitHeaderPolicy,
    options: RateLimitHeaderOptions
  ): Response {
    const retryAfter = RateLimitHeaders.seconds(result.retryAfterMs)
    const reset = String(result.allowed ? Math.ceil(result.resetMs / 1000) : retryAfter)
    const limit = String(result.limit)
    const remaining = String(result.remaining)
    const window = policy.windowSeconds === undefined ? '' : `;w=${policy.windowSeconds}`
    // One batch write (`setHeaders`) instead of one `setHeader()` per header; same order as before.
    const headers: Record<string, string> = {}

    if (options.headers === 'draft-11') {
      headers['RateLimit-Policy'] = `${policy.quotedName};q=${limit}${window}`
      headers.RateLimit = `${policy.quotedName};r=${remaining};t=${reset}`
    } else if (options.headers === 'draft-6') {
      headers['RateLimit-Limit'] = limit
      headers['RateLimit-Remaining'] = remaining
      headers['RateLimit-Reset'] = reset
      headers['RateLimit-Policy'] = `${limit}${window}`
    }

    if (options.legacyHeaders) {
      headers['X-RateLimit-Limit'] = limit
      headers['X-RateLimit-Remaining'] = remaining
      headers['X-RateLimit-Reset'] = reset
    }

    if (!result.allowed) headers['Retry-After'] = String(retryAfter)
    response.setHeaders(headers)
    return response
  },

  /** ms -> `Retry-After` delay-seconds (RFC 9110 §10.2.3): integer, at least 1. */
  seconds(ms: number): number {
    return Math.max(1, Math.ceil(ms / 1000))
  },

  /** sf-string (RFC 9651 §3.3.3): quoted, with `\` and `"` escaped. */
  sfString(value: string): string {
    return `"${value.replace(/[\\"]/g, '\\$&')}"`
  }
})
