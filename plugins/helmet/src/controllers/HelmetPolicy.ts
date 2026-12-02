import { mergeDefined } from '@asterflow/plugin'
import type { DefaultHeader } from '@asterflow/response'
import type { HelmetHeaderTuple, HelmetOptions, HelmetRouteOptions } from '../types/helmet'
import type { HelmetPolicyCacheEntry } from '../types/helmetPolicy'
import { ContentSecurityPolicy } from './ContentSecurityPolicy'
import { HelmetHeaders } from './HelmetHeaders'
import { HelmetValidation } from './HelmetValidation'

const OPTION_KEYS: readonly (keyof HelmetOptions)[] = [
  'contentSecurityPolicy', 'strictTransportSecurity', 'xContentTypeOptions', 'xFrameOptions', 'referrerPolicy',
  'crossOriginOpenerPolicy', 'crossOriginResourcePolicy', 'crossOriginEmbedderPolicy', 'originAgentCluster',
  'xDnsPrefetchControl', 'xDownloadOptions', 'xPermittedCrossDomainPolicies', 'permissionsPolicy', 'xPoweredBy', 'xXssProtection'
]

/** Old helmet names (v4-v6) mapped to the current ones. */
const LEGACY_ALIASES: Readonly<Record<string, keyof HelmetOptions>> = {
  hsts: 'strictTransportSecurity',
  noSniff: 'xContentTypeOptions',
  frameguard: 'xFrameOptions',
  dnsPrefetchControl: 'xDnsPrefetchControl',
  ieNoOpen: 'xDownloadOptions',
  permittedCrossDomainPolicies: 'xPermittedCrossDomainPolicies',
  hidePoweredBy: 'xPoweredBy',
  xssFilter: 'xXssProtection'
}

/**
 * Final set of headers of an app (or of a route with `.helmet({...})`),
 * validated and precomputed once. Per request, `apply()` only copies strings.
 *
 * A route override replaces only the keys it declares: an object replaces the
 * options of that header, `true` goes back to the helmet default, and the CSP
 * directives are merged one by one over the app ones (`null` removes one).
 */
export class HelmetPolicy {
  static readonly #cache = new WeakMap<object, HelmetPolicyCacheEntry>()

  /** Precomputed headers, except the CSP. */
  readonly headers: readonly HelmetHeaderTuple[]
  readonly csp: ContentSecurityPolicy | null
  readonly removePoweredBy: boolean
  readonly warnings: readonly string[]
  /**
   * Everything `defaultsFor()` writes, precomputed with lowercase names: the
   * headers, the CSP when it has no nonce, and `x-powered-by: null` (removal).
   */
  readonly #defaults: readonly DefaultHeader[]
  /** `#defaults` without the CSP, when the CSP uses a per-response nonce. */
  readonly #noncedBase: readonly DefaultHeader[] | null
  readonly #options: HelmetOptions

  /**
   * Policy of the app (without `route`) or of the route, cached per options object.
   * `null` when the route passed `false`. Throws `TypeError` for invalid options.
   * The cache is by object identity: treat the options as immutable (changing them later
   * returns the old policy), or use `new HelmetPolicy(options)` for an uncached version.
   */
  static for(appOptions: HelmetOptions): HelmetPolicy
  static for(appOptions: HelmetOptions, route: HelmetOptions): HelmetPolicy
  static for(appOptions: HelmetOptions, route: HelmetRouteOptions | undefined): HelmetPolicy | null
  static for(appOptions: HelmetOptions, route?: HelmetRouteOptions): HelmetPolicy | null {
    let entry = HelmetPolicy.#cache.get(appOptions)
    if (!entry) {
      entry = { policy: new HelmetPolicy(appOptions), routes: new WeakMap() }
      HelmetPolicy.#cache.set(appOptions, entry)
    }
    if (route === undefined) return entry.policy
    if (route === false) return null
    let policy = entry.routes.get(route)
    if (!policy) {
      policy = new HelmetPolicy(route, entry.policy)
      entry.routes.set(route, policy)
    }
    return policy
  }

  /** @param base - App policy over which `options` (of a route) is applied. */
  constructor(options: HelmetOptions = {}, base?: HelmetPolicy) {
    const where = base ? 'route options' : 'options'
    HelmetValidation.options(where, options)
    HelmetValidation.keys('', options, OPTION_KEYS, LEGACY_ALIASES)
    // A copy: the user options are never changed. An `undefined` key keeps the inherited value.
    const merged = mergeDefined<HelmetOptions>(base ? base.#options : {}, options)
    this.#options = merged

    this.csp = HelmetPolicy.#csp(options.contentSecurityPolicy, base)
    this.headers = Object.freeze([
      HelmetHeaders.crossOriginEmbedderPolicy(merged.crossOriginEmbedderPolicy),
      HelmetHeaders.crossOriginOpenerPolicy(merged.crossOriginOpenerPolicy),
      HelmetHeaders.crossOriginResourcePolicy(merged.crossOriginResourcePolicy),
      HelmetHeaders.originAgentCluster(merged.originAgentCluster),
      HelmetHeaders.referrerPolicy(merged.referrerPolicy),
      HelmetHeaders.strictTransportSecurity(merged.strictTransportSecurity),
      HelmetHeaders.xContentTypeOptions(merged.xContentTypeOptions),
      HelmetHeaders.xDnsPrefetchControl(merged.xDnsPrefetchControl),
      HelmetHeaders.xDownloadOptions(merged.xDownloadOptions),
      HelmetHeaders.xFrameOptions(merged.xFrameOptions),
      HelmetHeaders.xPermittedCrossDomainPolicies(merged.xPermittedCrossDomainPolicies),
      HelmetHeaders.xXssProtection(merged.xXssProtection),
      HelmetHeaders.permissionsPolicy(merged.permissionsPolicy)
    ].filter((header) => header !== null))
    this.removePoweredBy = HelmetValidation.flag('xPoweredBy', merged.xPoweredBy, true)
    this.warnings = this.csp?.warnings ?? []

    const pairs: DefaultHeader[] = this.headers.map(([name, value]) => [name.toLowerCase(), value])
    if (this.removePoweredBy) pairs.push(['x-powered-by', null])
    this.#noncedBase = this.csp?.usesNonce ? Object.freeze(pairs) : null
    this.#defaults = this.csp && !this.csp.usesNonce ? Object.freeze([...pairs, [this.csp.headerName.toLowerCase(), this.csp.value()]]) : Object.freeze(pairs)
  }

  /**
   * Default headers for `AsterResponse.defaultHeaders()`: the cached pairs, with
   * no per-request work unless the CSP uses a nonce.
   *
   * @param nonce - Response nonce (only read when the CSP uses `ContentSecurityPolicy.NONCE`).
   * @returns Pairs with lowercase names; handler-set headers win, `x-powered-by` is removed.
   */
  defaultsFor(nonce?: string): readonly DefaultHeader[] {
    const csp = this.csp
    if (this.#noncedBase === null || csp === null) return this.#defaults
    return [...this.#noncedBase, [csp.headerName.toLowerCase(), csp.value(nonce)]]
  }

  /** `true` when the CSP needs the per-response nonce (`defaultsFor(nonce)`). */
  get usesNonce(): boolean {
    return this.#noncedBase !== null
  }

  /**
   * Writes the headers to `headers`. A header already set (by the handler)
   * wins, as in helmet (which runs before the handler). `nonce` goes into the CSP
   * when it uses `ContentSecurityPolicy.NONCE`.
   */
  apply(headers: Headers, nonce?: string): void {
    for (const [name, value] of this.headers) {
      if (!headers.has(name)) headers.set(name, value)
    }
    if (this.csp && !headers.has(this.csp.headerName)) headers.set(this.csp.headerName, this.csp.value(nonce))
    if (this.removePoweredBy) headers.delete('X-Powered-By')
  }

  static #csp(option: HelmetOptions['contentSecurityPolicy'], base: HelmetPolicy | undefined): ContentSecurityPolicy | null {
    if (option === undefined && base) return base.csp
    const options = HelmetValidation.section('contentSecurityPolicy', option)
    if (!options) return null
    // `true` = helmet defaults; an object on a route merges over the app CSP.
    return new ContentSecurityPolicy(options, option === true ? undefined : base?.csp ?? undefined)
  }
}
