import { assertKnownOptions, mergeDefined } from '@asterflow/plugin'
import type { AsterResponse } from '@asterflow/response'
import type { CorsHeaders, CorsLogger, CorsOptions, CorsRequest, CorsRequestInfo, CorsRouteOptions } from '../types/cors'
import type { OriginRule } from '../types/corsPolicy'
import { origins, serialized, tokens, TOKEN } from './corsRules'

const OPTION_NAMES: readonly (keyof CorsOptions)[] = [
  'origin', 'credentials', 'methods', 'allowedHeaders', 'exposedHeaders', 'maxAge',
  'preflightContinue', 'optionsSuccessStatus', 'allowPrivateNetwork'
]
/** Methods Fetch normalizes to uppercase; the others keep their case. */
const NORMALIZED_METHODS: ReadonlySet<string> = new Set(['DELETE', 'GET', 'HEAD', 'OPTIONS', 'POST', 'PUT'])
/** Results of `inspect()`: a hand-built info is treated as a request, never trusted. */
const INSPECTED = new WeakSet<CorsRequestInfo>()

/**
 * CORS policy (Fetch Standard) of a config: validates the options once and computes
 * the headers of each request. Immutable; cached by `CorsPolicy.for(config, route)`.
 */
export class CorsPolicy {
  static readonly DEFAULTS: CorsOptions = Object.freeze({
    origin: '*',
    credentials: false,
    methods: Object.freeze(['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE']),
    exposedHeaders: Object.freeze([]),
    preflightContinue: false,
    optionsSuccessStatus: 204,
    allowPrivateNetwork: false
  })

  static readonly #cache = new WeakMap<object, WeakMap<object, CorsPolicy>>()
  static readonly #NO_ROUTE = {}

  readonly credentials: boolean
  readonly methods: readonly string[]
  readonly allowedHeaders: readonly string[] | undefined
  readonly exposedHeaders: readonly string[]
  readonly maxAge: number | undefined
  readonly preflightContinue: boolean
  readonly optionsSuccessStatus: 200 | 204
  readonly allowPrivateNetwork: boolean
  /** Valid but risky configurations; the plugin logs them once. */
  readonly warnings: readonly string[]
  readonly #origin: OriginRule
  readonly #preflightVary: string

  constructor(options: CorsOptions) {
    assertKnownOptions('cors', options, OPTION_NAMES)
    const warnings: string[] = []
    for (const name of ['credentials', 'preflightContinue', 'allowPrivateNetwork'] as const) {
      if (typeof options[name] !== 'boolean') throw new TypeError(`cors: "${name}" must be a boolean, got ${String(options[name])}`)
    }
    const { credentials, maxAge, optionsSuccessStatus } = options
    if (optionsSuccessStatus !== 200 && optionsSuccessStatus !== 204) throw new TypeError(`cors: "optionsSuccessStatus" must be 200 or 204, got ${String(optionsSuccessStatus)}`)
    if (maxAge !== undefined && (!Number.isInteger(maxAge) || maxAge < 0)) throw new TypeError(`cors: "maxAge" must be a non-negative integer, got ${String(maxAge)}`)
    this.credentials = credentials
    this.preflightContinue = options.preflightContinue
    this.allowPrivateNetwork = options.allowPrivateNetwork
    this.optionsSuccessStatus = optionsSuccessStatus
    this.maxAge = maxAge
    this.#origin = origins(options.origin, warnings)
    this.methods = [...new Set(tokens('methods', options.methods).map((method) => NORMALIZED_METHODS.has(method.toUpperCase()) ? method.toUpperCase() : method))]
    this.allowedHeaders = options.allowedHeaders && [...new Set(tokens('allowedHeaders', options.allowedHeaders).map((name) => name.toLowerCase()))]
    let exposed = tokens('exposedHeaders', options.exposedHeaders)
      .filter((name, index, all) => all.findIndex((seen) => seen.toLowerCase() === name.toLowerCase()) === index)

    if (credentials) {
      // `*` + credentials fails closed in the browser; reflecting everything here would be a hole.
      if (this.#origin.kind === 'any') throw new TypeError('cors: "credentials: true" cannot be used with origin "*"; list the allowed origins, or pass origin: true to explicitly reflect every origin')
      if (this.#origin.kind === 'reflect') warnings.push('credentials with origin true reflects every Origin with credentials; list the allowed origins instead')
      if (this.methods.includes('*')) warnings.push('methods "*" is not a wildcard with credentials; the requested method is reflected')
      if (this.allowedHeaders?.includes('*')) warnings.push('allowedHeaders "*" is not a wildcard with credentials; the requested headers are reflected')
      if (exposed.includes('*')) {
        warnings.push('exposedHeaders "*" is not a wildcard with credentials and was dropped')
        exposed = exposed.filter((name) => name !== '*')
      }
    }
    this.exposedHeaders = exposed
    this.warnings = Object.freeze(warnings)
    this.#preflightVary = ['Origin', 'Access-Control-Request-Method', 'Access-Control-Request-Headers', ...this.allowPrivateNetwork ? ['Access-Control-Request-Private-Network'] : []].join(', ')
  }

  /** Policy of `options` with the route override (`undefined` keys ignored), cached; `null` for `.cors(false)`. */
  static for(options: CorsOptions): CorsPolicy
  static for(options: CorsOptions, route: CorsRouteOptions | undefined): CorsPolicy | null
  static for(options: CorsOptions, route?: CorsRouteOptions): CorsPolicy | null {
    if (route === false) return null
    let byRoute = CorsPolicy.#cache.get(options)
    if (!byRoute) CorsPolicy.#cache.set(options, byRoute = new WeakMap())
    const key = route ?? CorsPolicy.#NO_ROUTE
    let policy = byRoute.get(key)
    if (!policy) byRoute.set(key, policy = new CorsPolicy(route ? mergeDefined(options, route) : options))
    return policy
  }

  /** Reads the request headers once and tells a preflight from an actual request. */
  static inspect(request: CorsRequest): CorsRequestInfo {
    const headers: Readonly<Record<string, string | undefined>> = request.getHeaders()
    const method = request.getMethod()
    const requested = headers['access-control-request-method']
    const preflight = method.toUpperCase() === 'OPTIONS' && headers.origin !== undefined && requested !== undefined
    const info = Object.freeze({ request, headers, preflight, routeMethod: preflight ? requested : method })
    INSPECTED.add(info)
    return info
  }

  /**
   * Writes `headers`: every handler-set `Access-Control-*` is dropped (the policy is
   * authoritative) and `Vary` is merged case-insensitively under one key (`*` absorbs all).
   */
  static applyTo(response: AsterResponse, headers: CorsHeaders): void {
    const header: Record<string, string> = {}
    const vary: string[] = []
    for (const [name, value] of [...Object.entries(response.context.header), ...Object.entries(headers)] as [string, unknown][]) {
      const lower = name.toLowerCase()
      if (lower === 'vary') {
        if (value != null) vary.push(...String(value).split(',').map((item) => item.trim()).filter(Boolean))
      } else if (!lower.startsWith('access-control-') || name in headers) header[name] = value as string
    }
    const merged = vary.includes('*') ? ['*'] : vary.filter((name, index) => vary.findIndex((seen) => seen.toLowerCase() === name.toLowerCase()) === index)
    if (merged.length > 0) header.Vary = merged.join(', ')
    response.context = { ...response.context, header }
  }

  /** `Access-Control-Allow-Origin` value, or `null` when absent, malformed or refused. */
  async allowOrigin(request: CorsRequest, logger?: CorsLogger): Promise<string | null> {
    return this.#allow(request.getHeader('origin'), request, logger)
  }

  /** Preflight or actual request headers; synchronous unless the origin matcher is async. */
  headers(request: CorsRequest | CorsRequestInfo, logger?: CorsLogger): CorsHeaders | Promise<CorsHeaders> {
    const info = INSPECTED.has(request as CorsRequestInfo) ? request as CorsRequestInfo : CorsPolicy.inspect(request as CorsRequest)
    const allowed = this.#allow(info.headers.origin, info.request, logger)
    return allowed instanceof Promise ? allowed.then((value) => this.#build(info, value)) : this.#build(info, allowed)
  }

  #build(info: CorsRequestInfo, allowed: string | null): CorsHeaders {
    if (!info.preflight) {
      if (allowed === null) return { Vary: 'Origin' }
      return {
        'Access-Control-Allow-Origin': allowed,
        ...this.credentials && { 'Access-Control-Allow-Credentials': 'true' },
        ...this.exposedHeaders.length > 0 && { 'Access-Control-Expose-Headers': this.exposedHeaders.join(', ') },
        Vary: 'Origin'
      }
    }
    if (allowed === null) return { Vary: this.#preflightVary }
    const methods = this.#methodsFor(info.headers['access-control-request-method'])
    const requested = [...new Set((info.headers['access-control-request-headers'] ?? '').split(',').map((name) => name.trim().toLowerCase()).filter((name) => TOKEN.test(name)))]
    const allowHeaders = this.#headersFor(requested)
    return {
      'Access-Control-Allow-Origin': allowed,
      ...this.credentials && { 'Access-Control-Allow-Credentials': 'true' },
      ...methods && { 'Access-Control-Allow-Methods': methods },
      ...allowHeaders && { 'Access-Control-Allow-Headers': allowHeaders },
      ...this.maxAge !== undefined && { 'Access-Control-Max-Age': String(this.maxAge) },
      ...this.allowPrivateNetwork && info.headers['access-control-request-private-network'] === 'true' && { 'Access-Control-Allow-Private-Network': 'true' },
      Vary: this.#preflightVary
    }
  }

  /** A matcher that throws or rejects refuses (and is logged). */
  #allow(origin: string | undefined, request: CorsRequest, logger: CorsLogger | undefined): string | null | Promise<string | null> {
    if (origin === undefined || !serialized(origin)) return null
    const rule = this.#origin
    if (rule.kind === 'any') return '*'
    if (rule.kind === 'reflect') return origin
    if (rule.kind === 'list') return rule.exact.has(origin) || rule.patterns.some((pattern) => pattern.test(origin)) ? origin : null
    const fail = (error: unknown) => {
      logger?.error('CORS origin matcher failed; origin denied', error, { Origin: origin })
      return null
    }
    try {
      const result: unknown = rule.matcher(origin, request)
      if (typeof (result as PromiseLike<boolean> | null)?.then !== 'function') return result === true ? origin : null
      return Promise.resolve(result).then((value) => value === true ? origin : null, fail)
    } catch (error) {
      return fail(error)
    }
  }

  /** `*` is only a wildcard without credentials; with them the requested method is reflected. */
  #methodsFor(requested: string | undefined): string | undefined {
    if (!this.methods.includes('*')) return this.methods.length > 0 ? this.methods.join(', ') : undefined
    if (!this.credentials) return '*'
    const method = requested?.trim()
    return method && TOKEN.test(method) ? method : undefined
  }

  /** `undefined` reflects the requested ones; `*` does not cover `Authorization` and is not a wildcard with credentials. */
  #headersFor(requested: readonly string[]): string | undefined {
    const wildcard = this.allowedHeaders?.includes('*') === true
    if (this.allowedHeaders === undefined || (wildcard && this.credentials)) return requested.length > 0 ? requested.join(', ') : undefined
    if (wildcard) return requested.includes('authorization') ? '*, Authorization' : '*'
    return this.allowedHeaders.length > 0 ? this.allowedHeaders.join(', ') : undefined
  }
}
