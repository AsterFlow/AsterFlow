import type { HelmetHeaderTuple, HelmetOptions, ReferrerPolicyToken } from '../types/helmet'
import { ContentSecurityPolicy } from './ContentSecurityPolicy'
import { HelmetValidation } from './HelmetValidation'

/** 1 year: the hstspreload.org minimum and the helmet default. */
const ONE_YEAR = 31536000
const REFERRER_TOKENS: readonly ReferrerPolicyToken[] = [
  'no-referrer', 'no-referrer-when-downgrade', 'same-origin', 'origin', 'strict-origin',
  'origin-when-cross-origin', 'strict-origin-when-cross-origin', 'unsafe-url', ''
]
/** `sf-key` (RFC 9651 §3.2). */
const FEATURE_NAME = /^[a-z*][a-z0-9_.*-]*$/
/** Content allowed in an sf-string without escaping (visible ASCII, no `"` or `\`); the URL accepts `"` in the host. */
const SF_STRING = /^[\x21\x23-\x5b\x5d-\x7e]+$/
/**
 * Permissions-Policy allowlist items emitted as tokens (unquoted). `src`
 * only exists in an iframe's `allow` attribute, not in the header (Permissions Policy §5.2).
 */
const ALLOW_TOKENS = new Set(['self', '*'])

/**
 * Header compilers (except CSP, see `ContentSecurityPolicy`).
 * Each one validates the option and returns the ready `[name, value]` pair, or `null`
 * when the header is disabled. `undefined` = helmet v8 default.
 */
export class HelmetHeaders {
  /**
   * Headers sent with the default config (helmet v8, `helmet/index.ts`);
   * `X-Powered-By` is removed. CSP comes from `ContentSecurityPolicy` (single source).
   */
  static readonly DEFAULTS = Object.freeze({
    'Content-Security-Policy': new ContentSecurityPolicy().value(),
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Origin-Agent-Cluster': '?1',
    'Referrer-Policy': 'no-referrer',
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'X-Content-Type-Options': 'nosniff',
    'X-DNS-Prefetch-Control': 'off',
    'X-Download-Options': 'noopen',
    'X-Frame-Options': 'SAMEORIGIN',
    'X-Permitted-Cross-Domain-Policies': 'none',
    'X-XSS-Protection': '0'
  } as const satisfies Record<string, string>)

  /**
   * RFC 6797. `preload` requires `maxAge >= 31536000` and `includeSubDomains` (hstspreload.org).
   * Sent on every response, as in helmet v8; RFC 6797 §7.2 says an HSTS host
   * should not send it over plain HTTP, and browsers ignore it there (§8.1).
   * `maxAge` must fit `delta-seconds = 1*DIGIT` (§6.1.1): `1e21` would become
   * `max-age=1e+21` and the browser would discard the whole header.
   */
  static strictTransportSecurity(option?: HelmetOptions['strictTransportSecurity']): HelmetHeaderTuple | null {
    const path = 'strictTransportSecurity'
    const options = HelmetValidation.section(path, option)
    if (!options) return null
    HelmetValidation.keys(path, options, ['maxAge', 'includeSubDomains', 'preload'], { maxage: 'maxAge', includeSubdomains: 'includeSubDomains' })
    const raw = options.maxAge ?? ONE_YEAR
    const maxAge = typeof raw === 'number' ? Math.floor(raw) : Number.NaN
    if (!Number.isSafeInteger(maxAge) || maxAge < 0) {
      throw new TypeError(`helmet: ${path}.maxAge must be a number of seconds between 0 and ${Number.MAX_SAFE_INTEGER}, got ${HelmetValidation.show(raw)}. Please choose a positive integer`)
    }
    const includeSubDomains = HelmetValidation.flag(`${path}.includeSubDomains`, options.includeSubDomains, true)
    const preload = HelmetValidation.flag(`${path}.preload`, options.preload, false)
    if (preload && (maxAge < ONE_YEAR || !includeSubDomains)) {
      throw new TypeError(`helmet: ${path}.preload requires maxAge >= ${ONE_YEAR} and includeSubDomains (https://hstspreload.org)`)
    }
    let value = `max-age=${maxAge}`
    if (includeSubDomains) value += '; includeSubDomains'
    if (preload) value += '; preload'
    return ['Strict-Transport-Security', value]
  }

  static xContentTypeOptions(option?: boolean): HelmetHeaderTuple | null {
    return HelmetHeaders.#toggle('xContentTypeOptions', option, ['X-Content-Type-Options', 'nosniff'])
  }

  /** RFC 7034: only `DENY`/`SAMEORIGIN`; `ALLOW-FROM` is not supported (use `frame-ancestors`). */
  static xFrameOptions(option?: HelmetOptions['xFrameOptions']): HelmetHeaderTuple | null {
    const path = 'xFrameOptions'
    const options = HelmetValidation.section(path, option)
    if (!options) return null
    HelmetValidation.keys(path, options, ['action'])
    const action = typeof options.action === 'string' ? options.action.toLowerCase() : options.action
    if (action === 'allow-from') {
      throw new TypeError(`helmet: ${path}.action "ALLOW-FROM" is unsupported by browsers; use the Content-Security-Policy frame-ancestors directive instead`)
    }
    return ['X-Frame-Options', HelmetValidation.oneOf(`${path}.action`, action, ['deny', 'sameorigin'], 'sameorigin').toUpperCase()]
  }

  /**
   * A list becomes a fallback (`a,b`): the browser uses the last token it knows.
   * `''` (empty string) is only valid alone; in a list it would produce a malformed value (`,no-referrer`).
   */
  static referrerPolicy(option?: HelmetOptions['referrerPolicy']): HelmetHeaderTuple | null {
    const path = 'referrerPolicy'
    const options = HelmetValidation.section(path, option)
    if (!options) return null
    HelmetValidation.keys(path, options, ['policy'])
    const raw = options.policy ?? 'no-referrer'
    const tokens: unknown[] = Array.isArray(raw) ? raw : [raw]
    if (tokens.length === 0) throw new TypeError(`helmet: ${path}.policy must not be an empty list`)
    if (tokens.length > 1 && tokens.includes('')) throw new TypeError(`helmet: ${path}.policy can only be "" on its own, not inside a list`)
    const seen = new Set<string>()
    for (const token of tokens) {
      const valid = HelmetValidation.oneOf(`${path}.policy`, token, REFERRER_TOKENS, 'no-referrer')
      if (seen.has(valid)) throw new TypeError(`helmet: ${path}.policy has "${valid}" more than once`)
      seen.add(valid)
    }
    return ['Referrer-Policy', [...seen].join(',')]
  }

  static crossOriginOpenerPolicy(option?: HelmetOptions['crossOriginOpenerPolicy']): HelmetHeaderTuple | null {
    return HelmetHeaders.#policy('crossOriginOpenerPolicy', 'Cross-Origin-Opener-Policy', option,
      ['same-origin', 'same-origin-allow-popups', 'noopener-allow-popups', 'unsafe-none'], 'same-origin')
  }

  /** Only affects `no-cors` loads: does not interfere with CORS. */
  static crossOriginResourcePolicy(option?: HelmetOptions['crossOriginResourcePolicy']): HelmetHeaderTuple | null {
    return HelmetHeaders.#policy('crossOriginResourcePolicy', 'Cross-Origin-Resource-Policy', option, ['same-origin', 'same-site', 'cross-origin'], 'same-origin')
  }

  /** Disabled by default (as in helmet v8); `true` = `require-corp`. */
  static crossOriginEmbedderPolicy(option?: HelmetOptions['crossOriginEmbedderPolicy']): HelmetHeaderTuple | null {
    if (option === undefined) return null
    return HelmetHeaders.#policy('crossOriginEmbedderPolicy', 'Cross-Origin-Embedder-Policy', option, ['require-corp', 'credentialless', 'unsafe-none'], 'require-corp')
  }

  static originAgentCluster(option?: boolean): HelmetHeaderTuple | null {
    return HelmetHeaders.#toggle('originAgentCluster', option, ['Origin-Agent-Cluster', '?1'])
  }

  static xDnsPrefetchControl(option?: HelmetOptions['xDnsPrefetchControl']): HelmetHeaderTuple | null {
    const path = 'xDnsPrefetchControl'
    const options = HelmetValidation.section(path, option)
    if (!options) return null
    HelmetValidation.keys(path, options, ['allow'])
    return ['X-DNS-Prefetch-Control', HelmetValidation.flag(`${path}.allow`, options.allow, false) ? 'on' : 'off']
  }

  static xDownloadOptions(option?: boolean): HelmetHeaderTuple | null {
    return HelmetHeaders.#toggle('xDownloadOptions', option, ['X-Download-Options', 'noopen'])
  }

  static xPermittedCrossDomainPolicies(option?: HelmetOptions['xPermittedCrossDomainPolicies']): HelmetHeaderTuple | null {
    const path = 'xPermittedCrossDomainPolicies'
    const options = HelmetValidation.section(path, option)
    if (!options) return null
    HelmetValidation.keys(path, options, ['permittedPolicies'])
    return ['X-Permitted-Cross-Domain-Policies',
      HelmetValidation.oneOf(`${path}.permittedPolicies`, options.permittedPolicies, ['none', 'master-only', 'by-content-type', 'all'], 'none')]
  }

  /** Disables the legacy XSS auditor (OWASP): `0`. */
  static xXssProtection(option?: boolean): HelmetHeaderTuple | null {
    return HelmetHeaders.#toggle('xXssProtection', option, ['X-XSS-Protection', '0'])
  }

  /**
   * Structured Field dictionary (RFC 9651): `camera=(), geolocation=(self "https://a.test"), fullscreen=*`.
   * Disabled by default; an empty object also sends nothing.
   */
  static permissionsPolicy(option?: HelmetOptions['permissionsPolicy']): HelmetHeaderTuple | null {
    if (option === undefined || option === false) return null
    const features = HelmetValidation.options('permissionsPolicy', option)
    const members = Object.entries(features).map(([feature, allow]) => {
      if (!FEATURE_NAME.test(feature)) throw new TypeError(`helmet: permissionsPolicy has an invalid feature name ${JSON.stringify(feature)}`)
      return `${feature}=${HelmetHeaders.#allowlist(feature, allow)}`
    })
    return members.length === 0 ? null : ['Permissions-Policy', members.join(', ')]
  }

  static #allowlist(feature: string, allow: unknown): string {
    if (allow === true || allow === '*') return '*'
    if (allow === false) return '()'
    if (!Array.isArray(allow)) throw new TypeError(`helmet: permissionsPolicy.${feature} must be a list, "*" or a boolean`)
    const items = allow.map((item: unknown) => {
      if (typeof item === 'string' && ALLOW_TOKENS.has(item)) return item
      if (typeof item !== 'string' || !SF_STRING.test(item) || HelmetHeaders.#origin(item) !== item) {
        throw new TypeError(`helmet: permissionsPolicy.${feature} has ${HelmetValidation.show(item)}, which is not "self", "*" or a serialized http(s) origin (http[s]://host[:port])`)
      }
      return `"${item}"`
    })
    return `(${items.join(' ')})`
  }

  /** Serialized origin of an http(s) URL; allowlists only match document origins (Permissions Policy §2.4). */
  static #origin(value: string): string | undefined {
    try {
      const url = new URL(value)
      return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : undefined
    } catch {
      return undefined
    }
  }

  static #toggle(path: string, option: unknown, header: HelmetHeaderTuple): HelmetHeaderTuple | null {
    return HelmetValidation.flag(path, option, true) ? header : null
  }

  static #policy(path: string, name: string, option: unknown, allowed: readonly string[], fallback: string): HelmetHeaderTuple | null {
    const options = HelmetValidation.section(path, option)
    if (!options) return null
    HelmetValidation.keys(path, options, ['policy'])
    return [name, HelmetValidation.oneOf(`${path}.policy`, options.policy, allowed, fallback)]
  }
}
