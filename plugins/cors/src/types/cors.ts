import type { AnyAsterRequest, PluginLogger } from '@asterflow/plugin'

/** Request seen by the plugin (any runtime): the core `AnyAsterRequest`. */
export type CorsRequest = AnyAsterRequest

/**
 * Decides whether `origin` (the `Origin` header exactly as sent) is accepted.
 * It may be asynchronous; throwing/rejecting or exceeding `matcherTimeoutMs` counts
 * as a refusal (and is logged). It only receives syntactically valid origins.
 */
export type CorsOriginMatcher = (origin: string, request: CorsRequest) => boolean | PromiseLike<boolean>

/**
 * - `'*'`: any origin (invalid with `credentials`: list the origins or use `true`).
 * - `true`: reflects any origin, including `null` (explicit opt-in to reflection).
 * - `string`: a serialized origin (`https://app.example.com`) or `'null'`.
 * - `RegExp`: tested against the whole origin (anchor it with `^...$`).
 * - a list of strings/RegExps, or a function (`CorsOriginMatcher`).
 */
export type CorsOrigin = true | string | RegExp | readonly (string | RegExp)[] | CorsOriginMatcher

/** Global options of the CORS plugin. */
export interface CorsOptions {
  /** Allowed origins. Default: `'*'`. */
  origin: CorsOrigin
  /** Sends `Access-Control-Allow-Credentials: true`. Default: `false`. */
  credentials: boolean
  /** Methods of `Access-Control-Allow-Methods`; `['*']` allows all. */
  methods: readonly string[]
  /** Headers of `Access-Control-Allow-Headers`; `undefined` reflects `Access-Control-Request-Headers`. */
  allowedHeaders?: readonly string[]
  /** Headers of `Access-Control-Expose-Headers`. Default: `[]`. */
  exposedHeaders: readonly string[]
  /** `Access-Control-Max-Age` in seconds (integer >= 0). Omitted by default. */
  maxAge?: number
  /** `true`: the preflight goes on to the `OPTIONS` route (or 404) instead of being answered by the plugin. */
  preflightContinue: boolean
  /** Status of the preflight answered by the plugin. Default: `204`. */
  optionsSuccessStatus: 200 | 204
  /** Answers `Access-Control-Allow-Private-Network: true` when requested (Private Network Access). */
  allowPrivateNetwork: boolean
  /** Maximum time (ms, integer > 0) of an async `origin` matcher; exceeding it refuses the origin. Default: `5000`. */
  matcherTimeoutMs?: number
}

/** Options of `.cors(...)` on a route: they override the global ones, or `false` turns CORS off on the route. */
export type CorsRouteOptions = Partial<CorsOptions> | false

/** CORS headers resolved for a request (canonical name => value). */
export type CorsHeaders = Readonly<Record<string, string>>

/** Logger accepted by `CorsPolicy` to report a failed matcher (`app.logger` or a plugin `logger` work). */
export type CorsLogger = Pick<PluginLogger, 'error'>

/** Result of `CorsPolicy.inspect(request)`: frozen and tied to its own `request`. */
export interface CorsRequestInfo {
  /** The inspected request (the same one the matcher uses). */
  readonly request: CorsRequest
  /** Request headers (lowercase names). */
  readonly headers: Readonly<Record<string, string | undefined>>
  /** `OPTIONS` with `Origin` and `Access-Control-Request-Method`. */
  readonly preflight: boolean
  /** Method of the route that will answer: the `Access-Control-Request-Method` on a preflight, otherwise the request one. */
  readonly routeMethod: string
}
