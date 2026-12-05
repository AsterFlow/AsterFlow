import { CookieSigner, type CookieOptions } from '@asterflow/cookie'
import { stringifySetCookie } from 'cookie'
import type { CsrfDefaults } from '../types/csrf'
import type { CsrfConfig, CsrfRouteOptions } from '../types/csrf'
import { CsrfError } from './CsrfError'
import { CsrfOrigin } from './CsrfOrigin'
import type { CsrfPolicy, CsrfPolicyBase, CsrfSettingsBase, ResolvedCsrfSettings } from '../types/csrfSettings'
import { CsrfSession } from './CsrfStore'
import { CsrfTokens } from './CsrfTokens'

/** Default values of the plugin config. */
export const DEFAULT_CSRF_CONFIG: CsrfDefaults = Object.freeze({
  mode: 'double-submit',
  header: 'x-csrf-token',
  bodyField: '_csrf',
  ignoredMethods: Object.freeze(['GET', 'HEAD', 'OPTIONS', 'TRACE']),
  trustedOrigins: Object.freeze([]),
  fetchMetadata: true,
  originCheck: 'lenient',
  sessionKey: '_csrf',
  tokenBytes: 32,
  maxBodyBytes: 1024 * 1024,
  mask: false
} satisfies CsrfDefaults)

const NO_SESSION_ID = (): undefined => undefined

/**
 * Validation and normalization of the plugin config and of the route overrides.
 *
 * @internal
 */
export class CsrfSettings {
  /** Route policies cached per options object (each `.csrf({...})` is resolved once). */
  static readonly #routes = new WeakMap<object, WeakMap<CsrfRouteOptions, CsrfPolicy>>()

  /**
   * @param hasSession - The app loads sessions with `request.session()`: double-submit
   * tokens are bound to them unless `sessionId` or `allowUnboundTokens` says otherwise.
   */
  static resolve(config: CsrfConfig, hasSession = false): ResolvedCsrfSettings {
    const merged = { ...DEFAULT_CSRF_CONFIG, ...CsrfSettings.#defined(config) }
    const { mode, tokenBytes, maxBodyBytes } = merged
    if (mode !== 'double-submit' && mode !== 'synchronizer') throw new CsrfError(`Invalid csrf mode: ${JSON.stringify(mode)}`, 'INVALID_CONFIG')
    // Cap: with `mask` the masked token (~2x the signed one in base64url) must fit in `CsrfTokens.MAX_LENGTH`.
    if (!Number.isSafeInteger(tokenBytes) || tokenBytes < 16 || tokenBytes > CsrfTokens.MAX_BYTES) {
      throw new CsrfError(`tokenBytes must be an integer between 16 and ${CsrfTokens.MAX_BYTES}`, 'INVALID_CONFIG')
    }
    if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 0) throw new CsrfError('maxBodyBytes must be an integer >= 0', 'INVALID_CONFIG')

    const cookie = merged.cookie ?? {}
    const secure = cookie.secure ?? true
    const cookieName = cookie.name ?? (secure ? '__Host-csrf' : 'csrf')
    const cookieOptions: CookieOptions = Object.freeze({
      path: cookie.path ?? '/',
      sameSite: cookie.sameSite ?? 'lax',
      secure,
      httpOnly: cookie.httpOnly ?? true,
      maxAge: cookie.maxAge
    })
    // Fails on `listen()` for an invalid name or attribute, not on the first request.
    try {
      stringifySetCookie({ ...cookieOptions, name: cookieName, value: 'x' })
    } catch (cause) {
      throw new CsrfError(`Invalid csrf cookie: ${(cause as Error).message}`, 'INVALID_CONFIG', { cause })
    }

    const bindsToSession = hasSession && merged.allowUnboundTokens !== true
    const sessionId = merged.sessionId ?? (bindsToSession ? CsrfSession.id : NO_SESSION_ID)
    const self = merged.selfOrigin === undefined ? undefined : [merged.selfOrigin].flat()
    const base: CsrfSettingsBase = {
      ...CsrfSettings.#policy(merged, merged),
      cookieName,
      cookieOptions,
      ignoredMethods: new Set(merged.ignoredMethods.map((method) => method.toUpperCase())),
      selfOrigins: self && new Set(self.map((entry) => CsrfOrigin.origin(entry, 'selfOrigin'))),
      sessionId,
      session: merged.session ?? CsrfSession.detect,
      sessionKey: merged.sessionKey,
      tokenBytes,
      maxBodyBytes,
      mask: merged.mask === true
    }

    const warnings: string[] = []
    // `Host` fallback: the scheme comes from the sent `Origin` itself.
    if (!self && merged.originCheck !== false) {
      warnings.push('CSRF selfOrigin not set: the origin check compares host:port only (RFC 6454 §4 requires scheme + host + port)')
    }
    if (mode === 'synchronizer') {
      // Not an error: user code may still put a store at `request.session`.
      if (!hasSession && !merged.session) {
        warnings.push('CSRF synchronizer mode found no session: register `@asterflow/session`, set `session`, or put an object with `get`/`set` at `request.session`; without one every unsafe request answers 500 CSRF_SESSION_MISSING')
      }
      return Object.freeze({ ...base, mode, warnings: Object.freeze(warnings) })
    }

    if (merged.secrets === undefined || merged.secrets.length === 0) {
      throw new CsrfError('The double-submit mode requires `secrets`', 'SECRET_MISSING')
    }
    const signer = new CookieSigner(merged.secrets, merged)
    if (signer.hasWeakSecret) warnings.push('allowWeakSecrets accepted a CSRF secret under 32 bytes: never use it in production')
    // Without `sessionId` the token is only signed: a token the attacker obtains on their
    // own visit works for any victim on whom they manage to plant the cookie.
    if (sessionId === NO_SESSION_ID && merged.allowUnboundTokens !== true) {
      warnings.push('CSRF double-submit tokens are not bound to a session (register `@asterflow/session`, set `sessionId`, or `allowUnboundTokens: true` to accept the risk)')
    }
    // Without `__Host-` a subdomain (or cleartext HTTP) can overwrite the cookie.
    if (!cookieName.startsWith('__Host-')) warnings.push('CSRF cookie name has no __Host- prefix, so subdomains can overwrite it')
    return Object.freeze({ ...base, mode, signer, warnings: Object.freeze(warnings) })
  }

  /** Effective policy of a route: `.csrf({...})` over the app config (cached). */
  static route(settings: ResolvedCsrfSettings, options: CsrfRouteOptions | undefined): CsrfPolicy {
    if (!options) return settings
    let byRoute = CsrfSettings.#routes.get(settings)
    if (!byRoute) CsrfSettings.#routes.set(settings, byRoute = new WeakMap())
    let policy = byRoute.get(options)
    if (!policy) byRoute.set(options, policy = CsrfSettings.#policy(options, settings))
    return policy
  }

  /** Removes `undefined` keys so they do not erase the defaults in the spread. */
  static #defined(config: CsrfConfig): CsrfConfig {
    return Object.fromEntries(Object.entries(config).filter(([, value]) => value !== undefined))
  }

  static #policy(options: CsrfRouteOptions, base: CsrfPolicyBase): CsrfPolicy {
    const trusted = options.trustedOrigins ? CsrfOrigin.trusted(options.trustedOrigins) : base.trusted ?? CsrfOrigin.trusted()
    return Object.freeze({
      header: (options.header ?? base.header).toLowerCase(),
      bodyField: options.bodyField ?? base.bodyField,
      trusted,
      originCheck: options.originCheck ?? base.originCheck,
      fetchMetadata: options.fetchMetadata ?? base.fetchMetadata
    })
  }
}
