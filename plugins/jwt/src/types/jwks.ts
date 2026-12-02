import type { JsonWebKey } from './webcrypto'

/** Entry of a JWKS: JWK with optional `kid`/`use`. */
export type JWKEntry = JsonWebKey & { kid?: string, use?: string }

/** Options of `RemoteJWKSet` (cache, cooldown, limits and dependency injection). */
export interface RemoteJWKSetOptions {
  /** Injectable `fetch` (tests, proxies). */
  fetch?: typeof fetch
  /** Cache validity in ms (default 600 000 = 10 min). */
  cacheMaxAge?: number
  /** Minimum interval between fetches (unknown `kid` or failed fetch) in ms (default 30 000). */
  cooldown?: number
  /**
   * How long, beyond `cacheMaxAge`, the old keys keep being valid
   * while the updates fail, in ms (default 86 400 000 = 24 h). After
   * that the failure is propagated: a key removed by the IdP does not stay trusted
   * forever just because the endpoint became unreachable.
   */
  maxStale?: number
  /** Fetch timeout (includes the body) in ms (default 5 000). */
  timeout?: number
  /** Maximum body size in bytes (default 524 288 = 512 KiB). */
  maxBytes?: number
  /** Maximum number of keys in the set (default 100). */
  maxKeys?: number
  /** Extra request headers. */
  headers?: Record<string, string>
  /** Injectable clock in ms (tests). */
  now?: () => number
}
