import { assertKnownOptions, mergeDefined } from '@asterflow/plugin'
import type { AsterResponse } from '@asterflow/response'
import type { CorsHeaders, CorsLogger, CorsOptions, CorsOriginMatcher, CorsRequest, CorsRequestInfo, CorsRouteOptions } from '../types/cors'
import type { OriginRule } from '../types/corsPolicy'

/** RFC 9110 §5.6.2 `tchar` (already lowercase for header names). */
const OPTION_NAMES: readonly (keyof CorsOptions)[] = [
  'origin', 'credentials', 'methods', 'allowedHeaders', 'exposedHeaders', 'maxAge',
  'preflightContinue', 'optionsSuccessStatus', 'allowPrivateNetwork', 'matcherTimeoutMs'
]
/** Names other CORS libraries use. */
const ALIASES: Readonly<Record<string, keyof CorsOptions>> = {
  origins: 'origin', allowedOrigins: 'origin', allowOrigin: 'origin', allowMethods: 'methods', allowedMethods: 'methods',
  allowHeaders: 'allowedHeaders', headers: 'allowedHeaders', exposeHeaders: 'exposedHeaders'
}
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
/**
 * A serialized origin (RFC 6454 §6.2): `scheme://host[:port]`. The host only accepts
 * visible ASCII without `@` (credentials), `?`, `#`, `/`, `,`, `\\`, space, control or obs-text.
 */
const ORIGIN_SYNTAX = /^[a-z][a-z0-9+.-]*:\/\/[A-Za-z0-9.\-_~%!$&'()*+;=:[\]]+$/i
/** Methods Fetch normalizes to uppercase ("normalize a method"); the others are compared with exact case. */
const NORMALIZED_METHODS: ReadonlySet<string> = new Set(['DELETE', 'GET', 'HEAD', 'OPTIONS', 'POST', 'PUT'])
/** Result of the race of an async matcher that exceeded `matcherTimeoutMs`. */
const TIMEOUT = Symbol('cors.matcherTimeout')
/** Minimum interval between two matcher failure logs on the same policy (avoids flooding the log). */
const FAILURE_LOG_INTERVAL_MS = 60_000
/** Prefix of the CORS protocol headers; with an active policy, only the plugin ones reach the client. */
const CORS_PREFIX = 'access-control-'
/** Maximum distinct origins memoized per list policy; the cache is cleared when full (bounded memory under origin spraying). */
const ORIGIN_CACHE_LIMIT = 256
/** Maximum distinct `Vary` values memoized by `applyTo` (policies produce a handful). */
const VARY_CACHE_LIMIT = 64

/**
 * Frozen result of `CorsPolicy.inspect()`. The private brand tells it from a
 * hand-built object (which is treated as a request) without a `WeakSet` entry per request.
 */
class InspectedRequest implements CorsRequestInfo {
  readonly #inspected = true

  /** See `CorsRequestInfo` for the fields. */
  constructor(
    readonly request: CorsRequest,
    readonly headers: CorsRequestInfo['headers'],
    readonly preflight: boolean,
    readonly routeMethod: string
  ) {
    Object.freeze(this)
  }

  /** Only trusts objects created by `inspect()` itself. */
  static is(target: CorsRequest | CorsRequestInfo): target is CorsRequestInfo {
    return #inspected in target
  }
}

/**
 * CORS policy (Fetch Standard, "CORS protocol") of a config: normalizes and
 * validates the options once, precomputes the fixed values and computes the
 * headers of each request. Instances are immutable and cached by
 * `CorsPolicy.for(config, route)`.
 */
export class CorsPolicy {
  static readonly DEFAULTS: CorsOptions = Object.freeze({
    origin: '*',
    credentials: false,
    methods: Object.freeze(['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE']),
    exposedHeaders: Object.freeze([]),
    preflightContinue: false,
    optionsSuccessStatus: 204,
    allowPrivateNetwork: false,
    matcherTimeoutMs: 5000
  })

  /** Actual request refused (or without `Origin`): only the `Vary`. */
  static readonly #DENIED_ACTUAL: CorsHeaders = Object.freeze({ Vary: 'Origin' })
  static readonly #cache = new WeakMap<object, WeakMap<object, CorsPolicy>>()
  static readonly #NO_ROUTE = {}
  /** `Vary` value of a computed header set -> its normalized form (see `#mergeVary`). */
  static readonly #varyCache = new Map<string, string>()

  readonly credentials: boolean
  readonly methods: readonly string[]
  readonly allowedHeaders: readonly string[] | undefined
  readonly exposedHeaders: readonly string[]
  readonly maxAge: number | undefined
  readonly preflightContinue: boolean
  readonly optionsSuccessStatus: 200 | 204
  readonly allowPrivateNetwork: boolean
  readonly matcherTimeoutMs: number
  /** Valid but risky configurations; the plugin logs them once. */
  readonly warnings: readonly string[]
  readonly #origin: OriginRule
  // Values that depend only on the policy: computed once, never per request.
  readonly #methodWildcard: boolean
  readonly #headerWildcard: boolean
  readonly #allowMethods: string | undefined
  readonly #allowHeaders: string | undefined
  readonly #exposeHeader: string | undefined
  readonly #preflightVary: string
  readonly #deniedPreflight: CorsHeaders
  /** ACAC/ACEH of the actual request (fixed per policy). */
  readonly #actualExtras: CorsHeaders
  /** Actual request allowed with origin `'*'`: always the same set. */
  readonly #anyActual: CorsHeaders
  /** Last matcher failure log (ms) and how many failures were suppressed since then. */
  #lastFailureLog = Number.NEGATIVE_INFINITY
  #suppressedFailures = 0
  /** Verdict of a `list` rule per raw `Origin` (`null` = refused); bounded by `ORIGIN_CACHE_LIMIT`. */
  readonly #originCache = new Map<string, string | null>()

  constructor(options: CorsOptions) {
    assertKnownOptions('cors', options, OPTION_NAMES, ALIASES)
    const warnings: string[] = []
    this.credentials = CorsPolicy.#boolean('credentials', options.credentials)
    this.preflightContinue = CorsPolicy.#boolean('preflightContinue', options.preflightContinue)
    this.allowPrivateNetwork = CorsPolicy.#boolean('allowPrivateNetwork', options.allowPrivateNetwork)
    this.optionsSuccessStatus = CorsPolicy.#successStatus(options.optionsSuccessStatus)
    this.matcherTimeoutMs = CorsPolicy.#timeout(options.matcherTimeoutMs)
    this.#origin = CorsPolicy.#parseOrigin(options.origin, warnings)
    this.methods = CorsPolicy.#methods(options.methods)
    this.allowedHeaders = options.allowedHeaders === undefined ? undefined : CorsPolicy.#headerNames('allowedHeaders', options.allowedHeaders)
    let exposedHeaders = CorsPolicy.#exposed(options.exposedHeaders)
    this.maxAge = CorsPolicy.#maxAge(options.maxAge)

    if (this.credentials) {
      // `*` + credentials fails closed in the browser; reflecting everything here would make it a hole (origin reflection).
      if (this.#origin.kind === 'any') {
        throw new TypeError('cors: "credentials: true" cannot be used with origin "*"; list the allowed origins, or pass origin: true to explicitly reflect every origin')
      }
      if (this.#origin.kind === 'reflect') warnings.push('credentials with origin true reflects every Origin with credentials; list the allowed origins instead')
      if (this.methods.includes('*')) warnings.push('methods "*" is not a wildcard with credentials; the requested method is reflected')
      if (this.allowedHeaders?.includes('*')) warnings.push('allowedHeaders "*" is not a wildcard with credentials; the requested headers are reflected')
      if (exposedHeaders.includes('*')) {
        warnings.push('exposedHeaders "*" is not a wildcard with credentials and was dropped')
        exposedHeaders = exposedHeaders.filter((name) => name !== '*')
      }
    }
    this.exposedHeaders = exposedHeaders
    this.warnings = Object.freeze(warnings)

    this.#methodWildcard = this.methods.includes('*')
    this.#headerWildcard = this.allowedHeaders?.includes('*') === true
    this.#allowMethods = this.methods.length > 0 ? this.methods.join(', ') : undefined
    this.#allowHeaders = this.allowedHeaders && this.allowedHeaders.length > 0 ? this.allowedHeaders.join(', ') : undefined
    this.#exposeHeader = exposedHeaders.length > 0 ? exposedHeaders.join(', ') : undefined
    const vary = ['Origin', 'Access-Control-Request-Method', 'Access-Control-Request-Headers']
    if (this.allowPrivateNetwork) vary.push('Access-Control-Request-Private-Network')
    this.#preflightVary = vary.join(', ')
    this.#deniedPreflight = Object.freeze({ Vary: this.#preflightVary })
    this.#actualExtras = Object.freeze({
      ...this.credentials && { 'Access-Control-Allow-Credentials': 'true' },
      ...this.#exposeHeader !== undefined && { 'Access-Control-Expose-Headers': this.#exposeHeader }
    })
    this.#anyActual = Object.freeze({ 'Access-Control-Allow-Origin': '*', ...this.#actualExtras, Vary: 'Origin' })
  }

  /**
   * Effective policy of `options` with the route override (`.cors(...)`), cached.
   * `null` when the route turned CORS off (`.cors(false)`). `undefined` keys
   * of the override are ignored (they do not erase the global value).
   */
  static for(options: CorsOptions): CorsPolicy
  static for(options: CorsOptions, route: CorsRouteOptions | undefined): CorsPolicy | null
  static for(options: CorsOptions, route?: CorsRouteOptions): CorsPolicy | null {
    if (route === false) return null
    const key = route ?? CorsPolicy.#NO_ROUTE
    let byRoute = CorsPolicy.#cache.get(options)
    if (!byRoute) CorsPolicy.#cache.set(options, byRoute = new WeakMap())
    let policy = byRoute.get(key)
    if (!policy) byRoute.set(key, policy = new CorsPolicy(route ? mergeDefined(options, route) : options))
    return policy
  }

  /** Reads the request headers only once; the result is passed to `headers()` and friends. */
  static inspect(request: CorsRequest): CorsRequestInfo {
    const headers: Readonly<Record<string, string | undefined>> = request.getHeaders()
    const method = request.getMethod()
    const requested = headers['access-control-request-method']
    const preflight = method.toUpperCase() === 'OPTIONS' && headers.origin !== undefined && requested !== undefined
    return new InspectedRequest(request, headers, preflight, preflight ? requested : method)
  }

  /** `target` already inspected (reuses the `inspect()`) or the request itself. */
  static #infoOf(target: CorsRequest | CorsRequestInfo): CorsRequestInfo {
    return InspectedRequest.is(target) ? target : CorsPolicy.inspect(target)
  }

  /**
   * Writes `headers` to the response. Every `Access-Control-*` already present (any
   * casing, set by the handler) is removed: the set computed by the policy is
   * authoritative, so a refused origin never goes out with an ACAO/ACAC from the handler.
   * `Vary` is merged (case-insensitive, no duplicates, `*` absorbs everything) and
   * each header stays under a single key: the `Headers` of `serialize()` is
   * case-insensitive and would keep only the last one. `Vary` values that are not
   * strings (untyped JS, `any`) are converted as `Headers.set` would;
   * `null`/`undefined` are ignored.
   */
  static applyTo(response: AsterResponse, headers: CorsHeaders): void {
    if (CorsPolicy.#applyFast(response, headers)) return
    const header: Record<string, string> = {}
    const vary: string[] = []
    for (const [name, value] of Object.entries(response.context.header) as [string, unknown][]) {
      const lower = name.toLowerCase()
      if (lower === 'vary') {
        if (value != null) vary.push(String(value))
      } else if (!lower.startsWith(CORS_PREFIX)) header[name] = value as string
    }
    for (const [name, value] of Object.entries(headers)) {
      if (name.toLowerCase() === 'vary') vary.push(String(value))
      else header[name] = value
    }
    const merged = CorsPolicy.#mergeVary(vary)
    if (merged) header.Vary = merged
    response.context = { ...response.context, header }
  }

  /**
   * Common case of `applyTo`: the response has no `Vary`/`Access-Control-*` of its own and
   * `headers` carries its `Vary` (if any) under the canonical key, so the set is written in
   * place with `setHeaders` (no record copy). Returns `false` when the general merge is needed.
   */
  static #applyFast(response: AsterResponse, headers: CorsHeaders): boolean {
    for (const name in response.context.header) {
      const lower = name.toLowerCase()
      if (lower === 'vary' || lower.startsWith(CORS_PREFIX)) return false
    }
    let vary: string | undefined
    for (const name in headers) {
      if (name === 'Vary') vary = headers[name]
      else if (name.toLowerCase() === 'vary') return false
    }
    if (vary === undefined) {
      response.setHeaders(headers)
      return true
    }
    const merged = CorsPolicy.#normalizedVary(String(vary))
    if (merged === vary) response.setHeaders(headers)
    else {
      const rest: Record<string, string> = {}
      for (const name in headers) if (name !== 'Vary') rest[name] = headers[name]!
      if (merged) rest.Vary = merged
      response.setHeaders(rest)
    }
    return true
  }

  /** `#mergeVary` of a single value, memoized (bounded by `VARY_CACHE_LIMIT`). */
  static #normalizedVary(value: string): string {
    let merged = CorsPolicy.#varyCache.get(value)
    if (merged === undefined) {
      if (CorsPolicy.#varyCache.size >= VARY_CACHE_LIMIT) CorsPolicy.#varyCache.clear()
      CorsPolicy.#varyCache.set(value, merged = CorsPolicy.#mergeVary([value]))
    }
    return merged
  }

  /**
   * `Access-Control-Allow-Origin` value: `'*'` or the request `Origin`
   * itself; `null` when absent, malformed (list, empty, with a path) or
   * refused. A matcher that throws or exceeds `matcherTimeoutMs` refuses.
   */
  async allowOrigin(request: CorsRequest, logger?: CorsLogger): Promise<string | null> {
    return this.#allowOrigin(request.getHeader('origin'), request, logger)
  }

  /**
   * `origin` always comes from the `request` itself (via `inspect`), never from outside.
   * Synchronous unless an async matcher is involved (no Promise per request otherwise).
   */
  #allowOrigin(origin: string | undefined, request: CorsRequest, logger: CorsLogger | undefined): string | null | Promise<string | null> {
    if (origin === undefined) return null
    const rule = this.#origin
    if (rule.kind === 'list') return this.#listed(rule.exact, rule.patterns, origin)
    if (origin !== 'null' && !ORIGIN_SYNTAX.test(origin)) return null
    switch (rule.kind) {
    case 'any': return '*'
    case 'reflect': return origin
    case 'matcher': return this.#match(rule.matcher, origin, request, logger)
    }
  }

  /** Verdict of a `list` rule (syntax + exact set + patterns), memoized per raw origin. */
  #listed(exact: ReadonlySet<string>, patterns: readonly RegExp[], origin: string): string | null {
    const cached = this.#originCache.get(origin)
    if (cached !== undefined) return cached
    const verdict = (origin === 'null' || ORIGIN_SYNTAX.test(origin)) && (exact.has(origin) || patterns.some((pattern) => pattern.test(origin))) ? origin : null
    if (this.#originCache.size >= ORIGIN_CACHE_LIMIT) this.#originCache.clear()
    this.#originCache.set(origin, verdict)
    return verdict
  }

  /**
   * Request headers: the preflight ones or the actual request ones. `target` is
   * the request or the result of `CorsPolicy.inspect(request)` (avoids reinspecting);
   * the `Origin` and the matcher `request` always come from the same object.
   */
  async headers(target: CorsRequest | CorsRequestInfo, logger?: CorsLogger): Promise<CorsHeaders> {
    return this.resolve(target, logger)
  }

  /**
   * Same as `headers()`, but synchronous whenever the origin rule is (`'*'`, `true`,
   * list or a matcher that returns a plain boolean): only an async matcher yields a Promise.
   * Used by the plugin hooks to avoid one Promise per request.
   */
  resolve(target: CorsRequest | CorsRequestInfo, logger?: CorsLogger): CorsHeaders | Promise<CorsHeaders> {
    const info = CorsPolicy.#infoOf(target)
    const allowed = this.#allowOrigin(info.headers.origin, info.request, logger)
    const build = info.preflight ? this.#preflightFor : this.#actualFor
    return typeof allowed === 'object' && allowed !== null
      ? allowed.then((value) => build.call(this, info, value))
      : build.call(this, info, allowed)
  }

  /** Actual request: ACAO, ACAC, ACEH and `Vary: Origin` (always, for shared caches). */
  async actualHeaders(target: CorsRequest | CorsRequestInfo, logger?: CorsLogger): Promise<CorsHeaders> {
    const info = CorsPolicy.#infoOf(target)
    return this.#actualFor(info, await this.#allowOrigin(info.headers.origin, info.request, logger))
  }

  /** Preflight: ACAO, ACAC, ACAM, ACAH, ACMA, Private Network and the `Vary` of the reflected fields. */
  async preflightHeaders(target: CorsRequest | CorsRequestInfo, logger?: CorsLogger): Promise<CorsHeaders> {
    const info = CorsPolicy.#infoOf(target)
    return this.#preflightFor(info, await this.#allowOrigin(info.headers.origin, info.request, logger))
  }

  /** Actual request headers for an already decided `allowed` origin. */
  #actualFor(_info: CorsRequestInfo, allowed: string | null): CorsHeaders {
    if (allowed === null) return CorsPolicy.#DENIED_ACTUAL
    if (allowed === '*') return this.#anyActual
    return { 'Access-Control-Allow-Origin': allowed, ...this.#actualExtras, Vary: 'Origin' }
  }

  /** Preflight headers for an already decided `allowed` origin. */
  #preflightFor(info: CorsRequestInfo, allowed: string | null): CorsHeaders {
    if (allowed === null) return this.#deniedPreflight
    const methods = this.#methodsFor(info.headers['access-control-request-method'])
    const allowHeaders = this.#headersFor(CorsPolicy.#headerList(info.headers['access-control-request-headers']))
    const privateNetwork = this.allowPrivateNetwork && info.headers['access-control-request-private-network'] === 'true'
    return {
      'Access-Control-Allow-Origin': allowed,
      ...this.credentials && { 'Access-Control-Allow-Credentials': 'true' },
      ...methods && { 'Access-Control-Allow-Methods': methods },
      ...allowHeaders && { 'Access-Control-Allow-Headers': allowHeaders },
      ...this.maxAge !== undefined && { 'Access-Control-Max-Age': String(this.maxAge) },
      ...privateNetwork && { 'Access-Control-Allow-Private-Network': 'true' },
      Vary: this.#preflightVary
    }
  }

  /**
   * A synchronous matcher is called directly; any thenable (native Promise, from another
   * realm or custom) is normalized with `Promise.resolve` and races against `matcherTimeoutMs`.
   */
  #match(matcher: CorsOriginMatcher, origin: string, request: CorsRequest, logger: CorsLogger | undefined): string | null | Promise<string | null> {
    try {
      const result: unknown = matcher(origin, request)
      if (typeof (result as PromiseLike<boolean> | null | undefined)?.then !== 'function') return result === true ? origin : null
      return this.#matchAsync(result as PromiseLike<boolean>, origin, logger)
    } catch (error) {
      this.#logFailure(logger, 'CORS origin matcher failed; origin denied', error, { Origin: origin })
      return null
    }
  }

  /** Thenable verdict of a matcher, raced against `matcherTimeoutMs`. */
  async #matchAsync(result: PromiseLike<boolean>, origin: string, logger: CorsLogger | undefined): Promise<string | null> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const verdict = await Promise.race([
        Promise.resolve(result),
        new Promise<typeof TIMEOUT>((resolve) => { timer = setTimeout(resolve, this.matcherTimeoutMs, TIMEOUT) })
      ])
      if (verdict === TIMEOUT) {
        this.#logFailure(logger, 'CORS origin matcher timed out; origin denied', undefined, { Origin: origin, TimeoutMs: this.matcherTimeoutMs })
        return null
      }
      return verdict === true ? origin : null
    } catch (error) {
      this.#logFailure(logger, 'CORS origin matcher failed; origin denied', error, { Origin: origin })
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Logs the matcher failure at most once every `FAILURE_LOG_INTERVAL_MS` per
   * policy; the next log reports how many were suppressed (`Suppressed`).
   */
  #logFailure(logger: CorsLogger | undefined, message: string, error: unknown, details: Record<string, unknown>): void {
    if (!logger) return
    const now = Date.now()
    if (now - this.#lastFailureLog < FAILURE_LOG_INTERVAL_MS) {
      this.#suppressedFailures++
      return
    }
    const suppressed = this.#suppressedFailures
    this.#lastFailureLog = now
    this.#suppressedFailures = 0
    logger.error(message, error, suppressed > 0 ? { ...details, Suppressed: suppressed } : details)
  }

  /** `*` is only a wildcard without credentials; with them the requested method is reflected. */
  #methodsFor(requested: string | undefined): string | undefined {
    if (!this.#methodWildcard) return this.#allowMethods
    if (!this.credentials) return '*'
    const method = requested?.trim()
    return method && TOKEN.test(method) ? method : undefined
  }

  /** `undefined` (default) reflects the requested ones; `*` does not cover `Authorization` and is not a wildcard with credentials. */
  #headersFor(requested: readonly string[]): string | undefined {
    if (this.allowedHeaders === undefined || (this.#headerWildcard && this.credentials)) {
      return requested.length > 0 ? requested.join(', ') : undefined
    }
    if (this.#headerWildcard) return requested.includes('authorization') ? '*, Authorization' : '*'
    return this.#allowHeaders
  }

  static #parseOrigin(origin: CorsOptions['origin'], warnings: string[]): OriginRule {
    if (origin === true) return { kind: 'reflect' }
    if (origin === '*') return { kind: 'any' }
    if (typeof origin === 'function') return { kind: 'matcher', matcher: origin }

    const entries: readonly unknown[] = Array.isArray(origin) ? origin : [origin]
    if (entries.length === 0) throw new TypeError('cors: "origin" must not be an empty list')
    const exact = new Set<string>()
    const patterns: RegExp[] = []
    for (const entry of entries) {
      if (entry instanceof RegExp) {
        warnings.push(...CorsPolicy.#patternRisks(entry))
        // No `g`/`y`: `lastIndex` would make repeated tests alternate.
        patterns.push(new RegExp(entry.source, entry.flags.replace(/[gy]/g, '')))
      } else if (typeof entry === 'string') {
        exact.add(CorsPolicy.#serializeOrigin(entry, warnings))
      } else {
        throw new TypeError(`cors: invalid origin entry ${String(entry)}; expected a string, RegExp, true or a function`)
      }
    }
    return { kind: 'list', exact, patterns }
  }

  /**
   * Classic origin RegExp mistakes (OWASP WSTG-CLNT-07): missing `^`/`$`,
   * `|` outside a group (`^a|b$` anchors each side only halfway) and an unescaped `.`.
   */
  static #patternRisks(pattern: RegExp): string[] {
    const source = pattern.source
    const risks: string[] = []
    if (!source.startsWith('^') || !source.endsWith('$')) {
      risks.push(`origin ${String(pattern)} is not anchored with ^ and $ and may match unintended origins`)
    }
    let depth = 0
    let inClass = false
    let alternation = false
    let dot = false
    for (let index = 0; index < source.length; index++) {
      const char = source[index]
      if (char === '\\') index++
      else if (inClass) inClass = char !== ']'
      else if (char === '[') inClass = true
      else if (char === '(') depth++
      else if (char === ')') depth--
      else if (char === '|' && depth === 0) alternation = true
      else if (char === '.') dot = true
    }
    if (alternation) risks.push(`origin ${String(pattern)} has a top-level "|", so ^ and $ do not bind every alternative; write it as ^(?:a|b)$`)
    if (dot) risks.push(`origin ${String(pattern)} has an unescaped "." that matches any character; escape it as \\.`)
    return risks
  }

  /** `'https://App.Example.com/'` becomes `'https://app.example.com'`; path, query, fragment or credentials are an error. */
  static #serializeOrigin(value: string, warnings: string[]): string {
    if (value === 'null') {
      warnings.push('origin "null" is allowed; it can be sent by sandboxed iframes and file: pages controlled by anyone')
      return value
    }
    let url: URL
    try {
      url = new URL(value)
    } catch {
      throw new TypeError(`cors: invalid origin "${value}"; expected a serialized origin such as "https://example.com"`)
    }
    if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash || value.includes('#') || url.username || url.password) {
      throw new TypeError(`cors: invalid origin "${value}"; an origin has no path, query, fragment or credentials`)
    }
    return `${url.protocol}//${url.host}`
  }

  static #boolean(option: string, value: boolean): boolean {
    if (typeof value !== 'boolean') throw new TypeError(`cors: "${option}" must be a boolean, got ${String(value)}`)
    return value
  }

  static #successStatus(value: 200 | 204): 200 | 204 {
    if (value !== 200 && value !== 204) throw new TypeError(`cors: "optionsSuccessStatus" must be 200 or 204, got ${String(value)}`)
    return value
  }

  static #timeout(value = 5000): number {
    if (!Number.isInteger(value) || value <= 0) throw new TypeError(`cors: "matcherTimeoutMs" must be a positive integer, got ${String(value)}`)
    return value
  }

  /** Valid tokens (RFC 9110), without surrounding spaces; the list must be an array. */
  static #tokens(option: string, values: readonly string[]): string[] {
    if (!Array.isArray(values)) throw new TypeError(`cors: "${option}" must be an array of strings`)
    return values.map((value) => {
      const token = typeof value === 'string' ? value.trim() : ''
      if (!TOKEN.test(token)) throw new TypeError(`cors: invalid ${option} entry ${JSON.stringify(value)}`)
      return token
    })
  }

  /** Only the six methods normalized by Fetch become uppercase; the rest keep their case (exact comparison). */
  static #methods(values: readonly string[]): string[] {
    const methods = CorsPolicy.#tokens('methods', values).map((method) => {
      const upper = method.toUpperCase()
      return NORMALIZED_METHODS.has(upper) ? upper : method
    })
    return [...new Set(methods)]
  }

  /** Header names case-insensitively; keeps the first spelling. */
  static #exposed(values: readonly string[]): string[] {
    const out: string[] = []
    for (const token of CorsPolicy.#tokens('exposedHeaders', values)) {
      if (!out.some((seen) => seen.toLowerCase() === token.toLowerCase())) out.push(token)
    }
    return out
  }

  static #headerNames(option: string, values: readonly string[]): string[] {
    return [...new Set(CorsPolicy.#tokens(option, values).map((name) => name.toLowerCase()))]
  }

  /** Sanitized `Access-Control-Request-Headers`: valid tokens, lowercase, no duplicates. */
  static #headerList(value: string | undefined): string[] {
    if (!value) return []
    const names = value.split(',').map((name) => name.trim().toLowerCase()).filter((name) => TOKEN.test(name))
    return [...new Set(names)]
  }

  static #maxAge(value: number | undefined): number | undefined {
    if (value === undefined) return undefined
    if (!Number.isInteger(value) || value < 0) throw new TypeError(`cors: "maxAge" must be a non-negative integer, got ${String(value)}`)
    return value
  }

  static #mergeVary(values: readonly string[]): string {
    const out: string[] = []
    for (const name of values.flatMap((value) => value.split(',')).map((name) => name.trim())) {
      if (name === '*') return '*'
      if (name && !out.some((seen) => seen.toLowerCase() === name.toLowerCase())) out.push(name)
    }
    return out.join(', ')
  }
}
