import type { AnyAsterRequest } from '@asterflow/request'
import type { CookieOptions, CookieSigner } from '@asterflow/cookie'
import type { CsrfOriginCheck, CsrfSessionStore } from './csrf'
import type { CsrfTrustedOrigins } from './csrfOrigin'

/**
 * Part of the config a route can override, already normalized.
 *
 * @internal
 */
export interface CsrfPolicy {
  /** Header that carries the token. */
  readonly header: string
  /** Body field with the token; `false` = does not read the body. */
  readonly bodyField: string | false
  /** Already normalized origin allowlist. */
  readonly trusted: CsrfTrustedOrigins
  /** `Origin`/`Referer` policy; `false` = off. */
  readonly originCheck: CsrfOriginCheck | false
  /** `Sec-Fetch-Site` check on. */
  readonly fetchMetadata: boolean
}

/**
 * Common fields of the resolved config, independent of the mode.
 *
 * @internal
 */
export interface CsrfSettingsBase extends CsrfPolicy {
  /** Final name of the token cookie. */
  readonly cookieName: string
  /** Attributes of the token cookie. */
  readonly cookieOptions: Readonly<CookieOptions>
  /** Methods never checked (uppercase). */
  readonly ignoredMethods: ReadonlySet<string>
  /** Full origins of the app itself; `undefined` = fallback through the `Host` header. */
  readonly selfOrigins?: ReadonlySet<string>
  /** Resolves the session id the token is bound to. */
  readonly sessionId: (request: AnyAsterRequest) => string | undefined | Promise<string | undefined>
  /** Resolves the session of the `synchronizer` mode. */
  readonly session: (request: AnyAsterRequest) => CsrfSessionStore | undefined | Promise<CsrfSessionStore | undefined>
  /** Key of the token in the session. */
  readonly sessionKey: string
  /** Random bytes of the token. */
  readonly tokenBytes: number
  /** Limit (bytes) of the body read. */
  readonly maxBodyBytes: number
  /** Masks the token returned by `csrfToken()`. */
  readonly mask: boolean
}

/** Resolved config of the `double-submit` mode. @internal */
export type DoubleSubmitSettings = Extract<ResolvedCsrfSettings, { mode: 'double-submit' }>

/**
 * Resolved config of an app (built once on `listen()`); the mode decides whether
 * there is a `signer`.
 *
 * @internal
 */
export type ResolvedCsrfSettings = (
  | CsrfSettingsBase & { readonly mode: 'double-submit', readonly signer: CookieSigner }
  | CsrfSettingsBase & { readonly mode: 'synchronizer', readonly signer?: never }
) & {
  /** Security warnings of the config, logged on `listen()`. */
  readonly warnings: readonly string[]
}

/**
 * Base of a policy before resolving the allowlist.
 * @internal
 */
export type CsrfPolicyBase = Omit<CsrfPolicy, 'trusted'> & { readonly trusted?: CsrfTrustedOrigins }
