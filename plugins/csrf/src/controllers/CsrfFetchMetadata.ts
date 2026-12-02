import { CsrfFailures } from './CsrfFailures'
import type { CsrfFailure } from '../types/csrf'
import { CsrfOrigin } from './CsrfOrigin'
import type { CsrfTrustedOrigins } from '../types/csrfOrigin'
import type { CsrfGuardHeaders } from '../types/csrfGuard'

/**
 * Fetch Metadata (`Sec-Fetch-Site`, W3C): `same-origin` and `none` (user-initiated
 * navigation) pass; any other value (`same-site`,
 * `cross-site` or unknown) only passes with an `Origin` from the allowlist.
 *
 * Stricter than the W3C isolation policy, which accepts `same-site`:
 * sibling subdomains (which can be compromised or plant cookies) must
 * be in `trustedOrigins`. Without the header (old browser, non-browser client)
 * the decision is left to the other checks.
 *
 * @internal
 */
export class CsrfFetchMetadata {
  static check(headers: CsrfGuardHeaders, trusted: CsrfTrustedOrigins): CsrfFailure | undefined {
    const site = headers['sec-fetch-site']
    if (site === undefined || site === 'same-origin' || site === 'none') return undefined
    const origin = headers.origin === undefined ? undefined : CsrfOrigin.parse(headers.origin)
    return origin && CsrfOrigin.isTrusted(origin, trusted) ? undefined : CsrfFailures.FETCH_SITE_REJECTED
  }
}
