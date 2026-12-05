import type { CsrfFailure, CsrfOriginCheck } from '../types/csrf'
import { CsrfError, CsrfFailures } from './CsrfError'
import type { CsrfDefaultPorts, CsrfTrustedOrigins } from '../types/csrfOrigin'
import type { CsrfGuardHeaders } from '../types/csrfGuard'

/**
 * `Origin`/`Referer` check (defense in depth, OWASP).
 *
 * Origin of the server itself: with `selfOrigin` configured, comparison by
 * full origin (scheme + host + port, RFC 6454 §4). Without it, documented
 * fallback: only host:port of the `Host` header (like Go's `CrossOriginProtection`),
 * since behind a TLS proxy the server does not know the scheme. The other
 * origins only pass by exact equality with the allowlist or by an anchored RegExp.
 *
 * @internal
 */
export class CsrfOrigin {
  /**
   * Normalizes the allowlist (`new URL(x).origin`); an invalid entry throws
   * `INVALID_CONFIG`. RegExps become `^(?:source)$` without the `g`/`y` flags
   * (no `lastIndex` state and no matching `https://example.com.attacker.net`).
   */
  static trusted(list: readonly (string | RegExp)[] = []): CsrfTrustedOrigins {
    const exact = new Set<string>()
    const patterns: RegExp[] = []
    for (const entry of list) {
      if (entry instanceof RegExp) {
        patterns.push(new RegExp(`^(?:${entry.source})$`, entry.flags.replace(/[gy]/g, '')))
        continue
      }
      exact.add(CsrfOrigin.origin(entry, 'trusted origin'))
    }
    return Object.freeze({ exact, patterns: Object.freeze(patterns) })
  }

  /** Serialized origin of a config entry; an invalid or opaque one throws `INVALID_CONFIG`. */
  static origin(entry: string, label: string): string {
    const origin = CsrfOrigin.parse(entry)
    if (!origin || origin === 'null') throw new CsrfError(`Invalid ${label}: ${JSON.stringify(entry)}`, 'INVALID_CONFIG')
    return origin
  }

  /** Serialized origin of a URL, or `undefined` if it is not parseable. */
  static parse(value: string): string | undefined {
    try {
      return new URL(value).origin
    } catch {
      return undefined
    }
  }

  /** `true` if `origin` (serialized) is in the allowlist. */
  static isTrusted(origin: string, trusted: CsrfTrustedOrigins): boolean {
    return trusted.exact.has(origin) || trusted.patterns.some((pattern) => pattern.test(origin))
  }

  /**
   * `true` if `origin` is the server's own: equality with `self` when
   * configured; otherwise (fallback) the same host:port of the `Host` header.
   */
  static isSelf(origin: string, headers: CsrfGuardHeaders, self?: ReadonlySet<string>): boolean {
    if (self) return self.has(origin)
    const host = headers.host
    if (!host) return false
    // `origin` is already serialized (`scheme://host[:port]`, without the default port).
    const sep = origin.indexOf('//')
    const scheme = origin.slice(0, sep)
    let expected = host.toLowerCase()
    const port = CsrfOrigin.#DEFAULT_PORTS[scheme]
    if (port && expected.endsWith(port)) expected = expected.slice(0, -port.length)
    return origin.slice(sep + 2) === expected
  }

  static readonly #DEFAULT_PORTS: CsrfDefaultPorts = { 'http:': ':80', 'https:': ':443' }

  /** Fails if `Origin` (or, lacking it, `Referer`) is not allowed. */
  static check(headers: CsrfGuardHeaders, mode: CsrfOriginCheck, trusted: CsrfTrustedOrigins, self?: ReadonlySet<string>): CsrfFailure | undefined {
    const source = headers.origin ?? headers.referer
    if (source === undefined || source === '') return mode === 'strict' ? CsrfFailures.ORIGIN_MISMATCH : undefined
    const origin = CsrfOrigin.parse(source)
    if (!origin || origin === 'null') return CsrfFailures.ORIGIN_MISMATCH
    return CsrfOrigin.isSelf(origin, headers, self) || CsrfOrigin.isTrusted(origin, trusted) ? undefined : CsrfFailures.ORIGIN_MISMATCH
  }

  /**
   * Fetch Metadata (`Sec-Fetch-Site`, W3C): `same-origin` and `none` (user-initiated
   * navigation) pass; any other value (`same-site`,
   * `cross-site` or unknown) only passes with an `Origin` from the allowlist.
 *
   * Stricter than the W3C isolation policy, which accepts `same-site`:
   * sibling subdomains (which can be compromised or plant cookies) must
   * be in `trustedOrigins`. Without the header (old browser, non-browser client)
   * the decision is left to the other checks.
   */
  static fetchSite(headers: CsrfGuardHeaders, trusted: CsrfTrustedOrigins): CsrfFailure | undefined {
    const site = headers['sec-fetch-site']
    if (site === undefined || site === 'same-origin' || site === 'none') return undefined
    const origin = headers.origin === undefined ? undefined : CsrfOrigin.parse(headers.origin)
    return origin && CsrfOrigin.isTrusted(origin, trusted) ? undefined : CsrfFailures.FETCH_SITE_REJECTED
  }
}
