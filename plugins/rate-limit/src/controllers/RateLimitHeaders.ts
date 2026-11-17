import type { AsterResponse } from '@asterflow/response'
import type { RateLimitHeaderOptions, RateLimitHeaderPolicy, RateLimitResult } from '../types/rateLimit'

/**
 * Headers de rate limit:
 * - `draft-11` (draft-ietf-httpapi-ratelimit-headers-11): `RateLimit-Policy: "name";q=100;w=60`
 *   e `RateLimit: "name";r=42;t=17`.
 * - `draft-6`: `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`, `RateLimit-Policy: 100;w=60`.
 * - `legacyHeaders`: `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`.
 * - Recusado: `Retry-After` (segundos, >= 1); `t`/`Reset` seguem o mesmo valor.
 * - `w` só sai quando a janela é um número inteiro de segundos (o draft não admite frações).
 *
 * Objeto congelado (não classe só-estática): sem construtor implícito que nunca roda.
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

    if (options.headers === 'draft-11') {
      response.setHeader('RateLimit-Policy', `${policy.quotedName};q=${limit}${window}`)
      response.setHeader('RateLimit', `${policy.quotedName};r=${remaining};t=${reset}`)
    } else if (options.headers === 'draft-6') {
      response.setHeader('RateLimit-Limit', limit)
      response.setHeader('RateLimit-Remaining', remaining)
      response.setHeader('RateLimit-Reset', reset)
      response.setHeader('RateLimit-Policy', `${limit}${window}`)
    }

    if (options.legacyHeaders) {
      response.setHeader('X-RateLimit-Limit', limit)
      response.setHeader('X-RateLimit-Remaining', remaining)
      response.setHeader('X-RateLimit-Reset', reset)
    }

    if (!result.allowed) response.setHeader('Retry-After', String(retryAfter))
    return response
  },

  /** ms → delay-seconds do `Retry-After` (RFC 9110 §10.2.3): inteiro, no mínimo 1. */
  seconds(ms: number): number {
    return Math.max(1, Math.ceil(ms / 1000))
  },

  /** sf-string (RFC 9651 §3.3.3): entre aspas, com `\` e `"` escapados. */
  sfString(value: string): string {
    return `"${value.replace(/[\\"]/g, '\\$&')}"`
  }
})
