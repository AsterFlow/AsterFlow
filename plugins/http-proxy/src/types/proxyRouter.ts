import type { HttpProxy } from '../controllers/HttpProxy'

/** Entry of the `ProxyRouter` prefix map. */
export interface ProxyRouterEntry {
  /** Normalized prefix. */
  prefix: string
  /** Proxy of the target bound to the prefix. */
  proxy: HttpProxy
}

/** Where the request matched and what goes to the upstream (`HttpProxy`). */
export interface ProxyRoute {
  /** Prefix removed from the path (absent when nothing was removed). */
  prefix?: string
  /** Path sent to the upstream before the rewrite (normalized, without a query). */
  rest: string
  /** Original query, with `?` (or `''`). */
  search?: string
}

/** Result of `ProxyRouter.match`: matched prefix and the responsible proxy. */
export interface ProxyMatch {
  /** Prefix matched in the map. */
  prefix: string
  /** Proxy of the target bound to the prefix. */
  proxy: HttpProxy
  /** Path sent to the upstream (without a query): without the prefix, unless `stripPrefix: false`. */
  rest: string
  /** Prefix removed from the path (absent when nothing was removed). */
  stripped?: string
}
