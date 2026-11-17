import type { AnyAsterRequest } from '@asterflow/request'
import { CookieSerializer, CookieSigner, type CookieOptions } from '@asterflow/cookie'
import { DEFAULT_CSRF_CONFIG, type CsrfConfig, type CsrfOriginCheck, type CsrfRouteOptions, type CsrfSessionStore } from '../types/csrf'
import { CsrfError } from './CsrfError'
import { CsrfOrigin, type CsrfTrustedOrigins } from './CsrfOrigin'
import { CsrfSession } from './CsrfSession'
import { CsrfTokens } from './CsrfTokens'

/**
 * Parte da config que uma rota pode sobrescrever, já normalizada.
 *
 * @internal
 */
export interface CsrfPolicy {
  readonly header: string
  readonly bodyField: string | false
  readonly trusted: CsrfTrustedOrigins
  readonly originCheck: CsrfOriginCheck | false
  readonly fetchMetadata: boolean
}

interface CsrfSettingsBase extends CsrfPolicy {
  readonly cookieName: string
  readonly cookieOptions: Readonly<CookieOptions>
  readonly ignoredMethods: ReadonlySet<string>
  /** Origens completas do próprio app; `undefined` = fallback pelo header `Host`. */
  readonly selfOrigins?: ReadonlySet<string>
  readonly sessionId: (request: AnyAsterRequest) => string | undefined
  readonly session: (request: AnyAsterRequest) => CsrfSessionStore | undefined
  readonly sessionKey: string
  readonly tokenBytes: number
  readonly maxBodyBytes: number
  readonly mask: boolean
}

/**
 * Config resolvida de um app (montada uma vez no `listen()`); o modo decide se
 * há `signer`.
 *
 * @internal
 */
export type ResolvedCsrfSettings = (
  | CsrfSettingsBase & { readonly mode: 'double-submit', readonly signer: CookieSigner }
  | CsrfSettingsBase & { readonly mode: 'synchronizer', readonly signer?: never }
) & {
  /** Avisos de segurança da config, logados no `listen()`. */
  readonly warnings: readonly string[]
}

const NO_SESSION_ID = (): undefined => undefined

/**
 * Validação e normalização da config do plugin e das sobrescritas de rota.
 *
 * @internal
 */
export class CsrfSettings {
  /** Políticas de rota em cache por objeto de opções (cada `.csrf({...})` é resolvido uma vez). */
  static readonly #routes = new WeakMap<object, WeakMap<CsrfRouteOptions, CsrfPolicy>>()

  static resolve(config: CsrfConfig): ResolvedCsrfSettings {
    const merged = { ...DEFAULT_CSRF_CONFIG, ...CsrfSettings.#defined(config) }
    const { mode, tokenBytes, maxBodyBytes } = merged
    if (mode !== 'double-submit' && mode !== 'synchronizer') throw new CsrfError(`Invalid csrf mode: ${JSON.stringify(mode)}`, 'INVALID_CONFIG')
    // Teto: com `mask` o token mascarado (~2x o assinado em base64url) precisa caber em `CsrfTokens.MAX_LENGTH`.
    if (!Number.isSafeInteger(tokenBytes) || tokenBytes < 16 || tokenBytes > CsrfTokens.MAX_BYTES) {
      throw new CsrfError(`tokenBytes must be an integer between 16 and ${CsrfTokens.MAX_BYTES}`, 'INVALID_CONFIG')
    }
    if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 0) throw new CsrfError('maxBodyBytes must be an integer >= 0', 'INVALID_CONFIG')

    const cookie = merged.cookie ?? {}
    const secure = cookie.secure ?? true
    const cookieName = cookie.name ?? (secure ? '__Host-csrf' : 'csrf')
    if (!CookieSerializer.NAME.test(cookieName)) throw new CsrfError(`Invalid csrf cookie name: ${JSON.stringify(cookieName)}`, 'INVALID_CONFIG')
    const cookieOptions: CookieOptions = Object.freeze({
      path: cookie.path ?? '/',
      sameSite: cookie.sameSite ?? 'lax',
      secure,
      httpOnly: cookie.httpOnly ?? true,
      maxAge: cookie.maxAge
    })
    // Valida prefixos (`__Host-` exige Secure + Path=/) e atributos já no `listen()`.
    CookieSerializer.serialize(cookieName, 'x', cookieOptions)

    const self = merged.selfOrigin === undefined ? undefined : [merged.selfOrigin].flat()
    const base: CsrfSettingsBase = {
      ...CsrfSettings.#policy(merged, merged),
      cookieName,
      cookieOptions,
      ignoredMethods: new Set(merged.ignoredMethods.map((method) => method.toUpperCase())),
      selfOrigins: self && new Set(self.map((entry) => CsrfOrigin.origin(entry, 'selfOrigin'))),
      sessionId: merged.sessionId ?? NO_SESSION_ID,
      session: merged.session ?? CsrfSession.detect,
      sessionKey: merged.sessionKey,
      tokenBytes,
      maxBodyBytes,
      mask: merged.mask === true
    }

    const warnings: string[] = []
    // Fallback pelo `Host`: o esquema vem do próprio `Origin` enviado.
    if (!self && merged.originCheck !== false) {
      warnings.push('CSRF selfOrigin not set: the origin check compares host:port only (RFC 6454 §4 requires scheme + host + port)')
    }
    if (mode === 'synchronizer') return Object.freeze({ ...base, mode, warnings: Object.freeze(warnings) })

    if (merged.secrets === undefined || merged.secrets.length === 0) {
      throw new CsrfError('The double-submit mode requires `secrets`', 'SECRET_MISSING')
    }
    const signer = new CookieSigner(merged.secrets)
    if (signer.hasWeakSecret) warnings.push('CSRF secret is shorter than the recommended 32 bytes')
    // Sem `sessionId` o token é só assinado: um token obtido pelo atacante na
    // própria visita vale para qualquer vítima em que ele consiga plantar o cookie.
    if (!merged.sessionId && merged.allowUnboundTokens !== true) {
      warnings.push('CSRF double-submit tokens are not bound to a session (set `sessionId`, or `allowUnboundTokens: true` to accept the risk)')
    }
    // Sem `__Host-` um subdomínio (ou HTTP em claro) pode sobrescrever o cookie.
    if (!cookieName.startsWith('__Host-')) warnings.push('CSRF cookie name has no __Host- prefix, so subdomains can overwrite it')
    return Object.freeze({ ...base, mode, signer, warnings: Object.freeze(warnings) })
  }

  /** Política efetiva de uma rota: `.csrf({...})` sobre a config do app (em cache). */
  static route(settings: ResolvedCsrfSettings, options: CsrfRouteOptions | undefined): CsrfPolicy {
    if (!options) return settings
    let byRoute = CsrfSettings.#routes.get(settings)
    if (!byRoute) CsrfSettings.#routes.set(settings, byRoute = new WeakMap())
    let policy = byRoute.get(options)
    if (!policy) byRoute.set(options, policy = CsrfSettings.#policy(options, settings))
    return policy
  }

  /** Remove chaves `undefined` para não apagarem os padrões no spread. */
  static #defined(config: CsrfConfig): CsrfConfig {
    return Object.fromEntries(Object.entries(config).filter(([, value]) => value !== undefined))
  }

  static #policy(options: CsrfRouteOptions, base: Omit<CsrfPolicy, 'trusted'> & { readonly trusted?: CsrfTrustedOrigins }): CsrfPolicy {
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
