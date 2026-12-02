import type { ProxyRequest } from './proxy'

/** Resolved `HttpProxy` target: an already validated fixed URL or a function evaluated per request. */
export type ResolvedTarget =
  | { readonly kind: 'fixed', readonly value: URL }
  | { readonly kind: 'dynamic', readonly fn: (request: ProxyRequest) => string | URL }

/** `fetch` error with the system cause (`code`, e.g. `ECONNREFUSED`). */
export interface FetchErrorCause {
  /** Underlying system error. */
  cause?: { code?: unknown }
}
