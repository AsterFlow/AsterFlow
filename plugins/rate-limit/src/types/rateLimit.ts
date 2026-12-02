/**
 * @file Public types of the rate limit plugin.
 * Types only: imported via `import type`/`export type *`, never loaded at runtime.
 */
import type { PluginLogger } from '@asterflow/plugin'
import type { AnyAsterRequest } from '@asterflow/request'
import type { AsterResponse } from '@asterflow/response'
import type { RouteDefinition } from '@asterflow/router'

/** Synchronous or asynchronous value (local: not part of the public API). */
type Awaitable<T> = T | Promise<T>

/** `fixed-window`: counter per window. `sliding-window`: weighted approximation (Cloudflare). */
export type RateLimitAlgorithm = 'fixed-window' | 'sliding-window'

/** `draft-11`: `RateLimit-Policy` + `RateLimit` (current IETF draft). `draft-6`: `RateLimit-Limit/Remaining/Reset`. */
export type RateLimitHeaderFormat = 'draft-11' | 'draft-6' | false

/** Proxy header read with `trustProxy` (only it: there is never a fallback to the other one). */
export type RateLimitProxyHeader = 'x-forwarded-for' | 'forwarded'

/**
 * Request whose address the default resolver did not find: `shared` counts all of them
 * in a common counter, `reject` answers 400 and `allow` lets it pass without a limit.
 */
export type RateLimitMissingKeyMode = 'shared' | 'reject' | 'allow'

/** Request received by `keyGenerator` and `skip` (any runtime). */
export type RateLimitRequest = AnyAsterRequest

/**
 * Counter storage with a TTL. An atomic counter is enough: Redis
 * implements it with `INCR` + `PEXPIRE key ttl NX`.
 */
export interface RateLimitStore {
  /** Atomic +1. A new or expired key starts at 1 with the given TTL. Returns the new total (integer >= 1, otherwise it is a store failure). */
  increment(key: string, ttlMs: number): Awaitable<number>
  /** Current total (integer >= 0), or `undefined` if the key does not exist/expired. */
  get(key: string): Awaitable<number | undefined>
  /** Removes the key. */
  reset(key: string): Awaitable<void>
}

/** Policy of a route (`.rateLimit({...})`) and base of the global config. */
export interface RateLimitOptions {
  /** Requests allowed per window (integer >= 0). */
  limit: number
  /** Window duration in ms (> 0, finite). */
  window: number
  /** Counting algorithm. Default `fixed-window`. */
  algorithm?: RateLimitAlgorithm
  /**
   * Policy name in the `draft-11` headers (printable ASCII). On a route without
   * `name`, it is derived from the global name + route (e.g. `default:get:/login`).
   */
  name?: string
  /** Client key; `undefined`/`''` lets the request pass without a limit. */
  keyGenerator?: (request: RateLimitRequest) => Awaitable<string | undefined>
}

/** Structural subset of `RouteEntry` read by the limiter. */
export interface RateLimitRoute {
  /** Path of the route. */
  readonly path: string
  /** HTTP methods of the route. */
  readonly methods: readonly string[]
  /** Route state (`entry.definition`, a core `RouteDefinition`) with the builder extensions (`.rateLimit(...)`). */
  readonly definition: Pick<RouteDefinition, 'extensions'>
}

/** Resolved global configuration of the plugin (every option filled in, except `keyGenerator`). */
export interface RateLimitConfig extends Required<Omit<RateLimitOptions, 'keyGenerator'>> {
  /** Client key; default: address resolved by `ClientAddress`. */
  keyGenerator?: RateLimitOptions['keyGenerator']
  /** `true` skips the request: nothing is counted and no header is sent. */
  skip?: (request: RateLimitRequest, route?: RateLimitRoute) => Awaitable<boolean>
  /** Default: a new `MemoryStore` per app (created on `listen()`). */
  store?: RateLimitStore
  /** Format of the `RateLimit` headers sent. */
  headers: RateLimitHeaderFormat
  /** Also sends `X-RateLimit-Limit/Remaining/Reset`. */
  legacyHeaders: boolean
  /** `true`: trusts the whole proxy header list. Number: count of trusted proxies. */
  trustProxy: boolean | number
  /** Header the proxy writes; it must match the proxy (the other one is ignored). */
  proxyHeader: RateLimitProxyHeader
  /** IPv6 prefix used as the key (bits), or `false` for the whole address. */
  ipv6Subnet: number | false
  /**
   * `true`: each client has its window shifted by a hash of the key, so the
   * quotas do not all renew at the same instant. `false`: windows aligned to the epoch.
   */
  staggerWindows: boolean
  /** Body of the 429 response. */
  message: string
  /** `true`: an error in the store/`skip`/`keyGenerator` is logged and the request passes. `false`: answers 503. */
  failOpen: boolean
  /**
   * Without a client address (and without `keyGenerator`). Default `shared`: never
   * lets a request through without counting. A `keyGenerator` that returns `undefined` is a
   * deliberate exemption and does not go through here.
   */
  onMissingKey: RateLimitMissingKeyMode
  /** Clock in ms (default `Date.now`). */
  clock?: () => number
}

/** Result of a count; also published in `request.rateLimit`. */
export interface RateLimitResult {
  /** Counted client key. */
  key: string
  /** Name of the policy. */
  policy: string
  /** Namespace of the policy counters (`global` or `route:<methods>:<path>`); identifies the counter in `reset(result)`. */
  namespace: string
  /** Limit of the policy. */
  limit: number
  /** Remaining quota in the window. */
  remaining: number
  /** Hits in the current window (including this one). */
  count: number
  /** ms until the quota renews (equal to `retryAfterMs` when refused). */
  resetMs: number
  /** ms until the next attempt may pass; 0 when allowed. */
  retryAfterMs: number
  /** `true` when the request passes. */
  allowed: boolean
}

/** Fixed header options per app. */
export interface RateLimitHeaderOptions {
  /** Format of the `RateLimit` headers. */
  headers: RateLimitHeaderFormat
  /** Also sends `X-RateLimit-*`. */
  legacyHeaders: boolean
}

/** Policy data used in the headers (precomputed once per policy). */
export interface RateLimitHeaderPolicy {
  /** Name already as an sf-string (`"default"`). */
  readonly quotedName: string
  /** Window in whole seconds, or `undefined` when it is not a whole number of seconds (`w` is omitted). */
  readonly windowSeconds: number | undefined
}

/** Arguments of `RateLimiter.handle` (subset of the `onRequest` hook args). */
export interface RateLimitHandleArgs {
  /** Current request. */
  request: RateLimitRequest
  /** Response (gets 429/503 when refused). */
  response: AsterResponse
  /** Matched route, if any. */
  router?: RateLimitRoute
  /** Plugin logger. */
  logger: PluginLogger
}
