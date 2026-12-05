import type { SetCookie } from 'cookie'

/** Codes of `CookieError`. */
export type CookieErrorCode =
  | 'INVALID_NAME'
  | 'SECRET_MISSING'
  | 'INVALID_SECRET'
  | 'SECRET_TOO_SHORT'
  | 'STATE_BOUND'

/** Values accepted in `SameSite` (`true` means `Strict`). */
export type CookieSameSite = NonNullable<SetCookie['sameSite']>
/** Values accepted in the `Priority` attribute (Chrome extension). */
export type CookiePriority = NonNullable<SetCookie['priority']>

/**
 * `Set-Cookie` attributes, passed as is to `stringifySetCookie` from `cookie`, which
 * validates names, domains, paths and dates. RFC 6265bis policies (prefixes, `Secure` for
 * `SameSite=None`) are not checked: the browser drops a cookie that breaks them.
 */
export type CookieOptions = Omit<SetCookie, 'name' | 'value'>

/** Plugin config (`app.use(cookiePlugin, config)`). */
export interface CookieConfig extends CookieSignerOptions {
  /** `[0]` signs; all verify (secret rotation). At least 32 bytes each. */
  secrets?: string | readonly string[]
  /** Attributes merged under the options of each call (`response.cookie`). */
  defaults?: CookieOptions
}

/** Options of `CookieSigner`. */
export interface CookieSignerOptions {
  /**
   * Accepts secrets under 32 bytes, which can be brute-forced from a single signed
   * cookie. Only for local development and tests. Default `false`.
   */
  allowWeakSecrets?: boolean
}

/**
 * (Frozen) result of `CookieSigner.unsign`: `rotated` means an old secret
 * validated (re-issue the cookie with `response.resignCookie`).
 */
export interface UnsignResult {
  /** Original verified value. */
  readonly value: string
  /** `true` when an old secret validated. */
  readonly rotated: boolean
}

/** Item of `details.issues` in the 422 of `.cookies(schema)`: only path and code, never the received value. */
export interface CookieIssue {
  /** Path of the invalid field. */
  path: (string | number)[]
  /** Problem code. */
  code: string
}

/**
 * Per-request plugin state in `request.locals.cookie`.
 * @internal
 */
export interface CookieLocals {
  /** Raw cookies from the header (frozen; separate from the typed view in `request.cookies`). */
  raw?: Readonly<Record<string, string>>
  /** `unsign` result by name (the route check and the handler do not pay the HMAC twice). */
  unsigned?: Map<string, UnsignResult | undefined>
}

/** Scope of a `Set-Cookie` line (RFC 6265 §5.3 step 11: name + Domain + Path). */
export type CookieScope = Pick<CookieOptions, 'domain' | 'path'>
