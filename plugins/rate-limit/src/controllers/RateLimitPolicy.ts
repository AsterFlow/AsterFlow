import { createHash } from 'node:crypto'
import { assertKnownOptions } from '@asterflow/plugin'
import type {
  RateLimitAlgorithm,
  RateLimitConfig,
  RateLimitHeaderPolicy,
  RateLimitMissingKeyMode,
  RateLimitOptions,
  RateLimitProxyHeader
} from '../types/rateLimit'
import { RateLimitHeaders } from './RateLimitHeaders'

/** Printable ASCII: what fits in an sf-string (RFC 9651 §3.3.3). */
const PRINTABLE_ASCII = /^[\x20-\x7E]+$/

const ROUTE_OPTIONS: readonly (keyof RateLimitOptions)[] = ['limit', 'window', 'algorithm', 'name', 'keyGenerator']
const OPTIONS: readonly (keyof RateLimitConfig)[] = [
  'limit', 'window', 'algorithm', 'name', 'keyGenerator', 'skip', 'store', 'headers', 'legacyHeaders', 'trustProxy',
  'proxyHeader', 'ipv6Subnet', 'staggerWindows', 'message', 'failOpen', 'onMissingKey', 'clock'
]
/** Names other rate limiters use. */
const ALIASES: Readonly<Record<string, string>> = { max: 'limit', windowMs: 'window', timeWindow: 'window', duration: 'window', standardHeaders: 'headers' }

/**
 * Compiled policy: limit, window, algorithm, name and the counters'
 * namespace. The global one uses `global`; each route with `.rateLimit({...})` has its
 * own namespace (replaces the global one, does not add to it) and, without `name`, its own
 * name derived from the route.
 */
export class RateLimitPolicy implements RateLimitHeaderPolicy {
  /** Plugin defaults (`app.use(rateLimitPlugin, { ... })` overrides field by field). Frozen: shared by every app. */
  static readonly DEFAULTS: Readonly<RateLimitConfig> = Object.freeze({
    limit: 60,
    window: 60_000,
    algorithm: 'fixed-window',
    name: 'default',
    headers: 'draft-11',
    legacyHeaders: false,
    trustProxy: false,
    proxyHeader: 'x-forwarded-for',
    ipv6Subnet: 56,
    staggerWindows: true,
    message: 'Too many requests, please try again later.',
    failOpen: true,
    onMissingKey: 'shared'
  })

  static readonly ALGORITHMS: readonly RateLimitAlgorithm[] = Object.freeze(['fixed-window', 'sliding-window'])
  static readonly PROXY_HEADERS: readonly RateLimitProxyHeader[] = Object.freeze(['x-forwarded-for', 'forwarded'])
  static readonly MISSING_KEY_MODES: readonly RateLimitMissingKeyMode[] = Object.freeze(['shared', 'reject', 'allow'])

  readonly limit: number
  readonly windowMs: number
  readonly algorithm: RateLimitAlgorithm
  readonly name: string
  readonly keyGenerator: RateLimitOptions['keyGenerator']
  readonly namespace: string
  readonly quotedName: string
  readonly windowSeconds: number | undefined
  /** Escaped namespace: never contains `|`, the `bucketKey` separator. */
  readonly #prefix: string

  private constructor(options: Required<Omit<RateLimitOptions, 'keyGenerator'>> & Pick<RateLimitOptions, 'keyGenerator'>, namespace: string) {
    this.limit = options.limit
    this.windowMs = options.window
    this.algorithm = options.algorithm
    this.name = options.name
    this.keyGenerator = options.keyGenerator
    this.namespace = namespace
    // Fixed per policy: computed once, not on every request.
    this.quotedName = RateLimitHeaders.sfString(options.name)
    // `w` (draft-ietf-httpapi-ratelimit-headers) is an integer in seconds: omitted if it would be rounded.
    this.windowSeconds = options.window % 1_000 === 0 ? options.window / 1_000 : undefined
    this.#prefix = RateLimitPolicy.escape(namespace)
  }

  /**
   * Policy from the base (global config) and, optionally, the route
   * override: omitted `algorithm` and `keyGenerator` inherit from the base; an omitted
   * `name` becomes `<base name>:<route>`, so two policies never share a name.
   *
   * Expects **already validated** options (does not validate again): the global config goes
   * through `validateConfig` in the `RateLimiter` constructor, and route options through
   * `validateRoute` in `.rateLimit(...)`. When calling directly, validate first with `validate`.
   */
  static from(base: RateLimitOptions, override?: RateLimitOptions, namespace = 'global'): RateLimitPolicy {
    const source = override ?? base
    const baseName = base.name ?? RateLimitPolicy.DEFAULTS.name
    const options = {
      limit: source.limit,
      window: source.window,
      algorithm: source.algorithm ?? base.algorithm ?? RateLimitPolicy.DEFAULTS.algorithm,
      name: source.name ?? (override ? RateLimitPolicy.deriveName(baseName, namespace) : baseName),
      keyGenerator: source.keyGenerator ?? base.keyGenerator
    }
    return new RateLimitPolicy(options, namespace)
  }

  /**
   * Name of a route policy without `name`: `<base>:<methods>:<path>`, or
   * `<base>:<hash>` when the path has characters outside printable ASCII.
   */
  static deriveName(baseName: string, namespace: string): string {
    const label = namespace.replace(/^route:/, '')
    const name = `${baseName}:${label}`
    return PRINTABLE_ASCII.test(name)
      ? name
      : `${baseName}:${createHash('sha256').update(namespace).digest('base64url').slice(0, 12)}`
  }

  /** Throws `TypeError` if `limit`, `window`, `algorithm`, `name` or `keyGenerator` is invalid. */
  static validate(options: RateLimitOptions): void {
    const { limit, window, algorithm, name, keyGenerator } = options
    if (!Number.isInteger(limit) || limit < 0) {
      throw new TypeError(`rate-limit: "limit" must be an integer >= 0 (received ${String(limit)})`)
    }
    if (typeof window !== 'number' || !Number.isFinite(window) || window <= 0) {
      throw new TypeError(`rate-limit: "window" must be a finite number of milliseconds > 0 (received ${String(window)})`)
    }
    if (algorithm !== undefined && !RateLimitPolicy.ALGORITHMS.includes(algorithm)) {
      throw new TypeError(`rate-limit: "algorithm" must be one of ${RateLimitPolicy.ALGORITHMS.join(', ')} (received ${String(algorithm)})`)
    }
    if (name !== undefined && (typeof name !== 'string' || !PRINTABLE_ASCII.test(name))) {
      throw new TypeError('rate-limit: "name" must be a non-empty string of printable ASCII characters')
    }
    if (keyGenerator !== undefined && typeof keyGenerator !== 'function') {
      throw new TypeError('rate-limit: "keyGenerator" must be a function')
    }
  }

  /** `validate` for the options of `.rateLimit({...})`, which also refuses an unknown name. */
  static validateRoute(options: RateLimitOptions): void {
    assertKnownOptions('rate-limit: .rateLimit()', options, ROUTE_OPTIONS, ALIASES)
    RateLimitPolicy.validate(options)
  }

  /** Validates the whole plugin config (global policy + general options). */
  static validateConfig(config: RateLimitConfig): void {
    assertKnownOptions('rate-limit', config, OPTIONS, ALIASES)
    RateLimitPolicy.validate(config)
    const { headers, legacyHeaders, trustProxy, proxyHeader, ipv6Subnet, staggerWindows, message, failOpen, onMissingKey, store, skip, clock } = config
    if (headers !== false && headers !== 'draft-11' && headers !== 'draft-6') {
      throw new TypeError(`rate-limit: "headers" must be 'draft-11', 'draft-6' or false (received ${String(headers)})`)
    }
    if (typeof trustProxy !== 'boolean' && !(Number.isInteger(trustProxy) && trustProxy >= 0)) {
      throw new TypeError('rate-limit: "trustProxy" must be a boolean or an integer >= 0 (number of trusted proxies)')
    }
    if (!RateLimitPolicy.PROXY_HEADERS.includes(proxyHeader)) {
      throw new TypeError(`rate-limit: "proxyHeader" must be one of ${RateLimitPolicy.PROXY_HEADERS.join(', ')} (received ${String(proxyHeader)})`)
    }
    if (!RateLimitPolicy.MISSING_KEY_MODES.includes(onMissingKey)) {
      throw new TypeError(`rate-limit: "onMissingKey" must be one of ${RateLimitPolicy.MISSING_KEY_MODES.join(', ')} (received ${String(onMissingKey)})`)
    }
    if (ipv6Subnet !== false && !(Number.isInteger(ipv6Subnet) && ipv6Subnet >= 1 && ipv6Subnet <= 128)) {
      throw new TypeError('rate-limit: "ipv6Subnet" must be an integer between 1 and 128, or false')
    }
    for (const [option, value] of [['legacyHeaders', legacyHeaders], ['staggerWindows', staggerWindows], ['failOpen', failOpen]] as const) {
      if (typeof value !== 'boolean') throw new TypeError(`rate-limit: "${option}" must be a boolean`)
    }
    if (typeof message !== 'string') throw new TypeError('rate-limit: "message" must be a string')
    const candidate: Partial<Record<'increment' | 'get' | 'reset', unknown>> | undefined = store
    if (candidate !== undefined && !(['increment', 'get', 'reset'] as const).every((method) => typeof candidate[method] === 'function')) {
      throw new TypeError('rate-limit: "store" must implement increment(), get() and reset()')
    }
    if (skip !== undefined && typeof skip !== 'function') throw new TypeError('rate-limit: "skip" must be a function')
    if (clock !== undefined && typeof clock !== 'function') throw new TypeError('rate-limit: "clock" must be a function')
  }

  /**
   * Counter key: `<namespace>|<client>|<window index>`, with namespace
   * and client escaped, so different (route, client) pairs never land in the
   * same counter.
   */
  bucketKey(clientKey: string, windowIndex: number): string {
    return `${this.#prefix}|${RateLimitPolicy.escape(clientKey)}|${windowIndex}`
  }

  /** `%` -> `%25` and `|` -> `%7C`: injective and never throws (unlike `encodeURIComponent` with lone surrogates). */
  static escape(value: string): string {
    // Fast path: addresses and most keys contain neither character (no new string).
    if (!value.includes('%') && !value.includes('|')) return value
    return value.replaceAll('%', '%25').replaceAll('|', '%7C')
  }
}
