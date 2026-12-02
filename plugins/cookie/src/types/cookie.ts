/** Codes of `CookieError`. */
export type CookieErrorCode =
  | 'INVALID_NAME'
  | 'INVALID_VALUE'
  | 'INVALID_OPTION'
  | 'PREFIX_VIOLATION'
  | 'TOO_LARGE'
  | 'SECRET_MISSING'
  | 'INVALID_SECRET'
  | 'SECRET_TOO_SHORT'
  | 'STATE_BOUND'

/** Values accepted in `SameSite` (`true` means `Strict`). */
export type CookieSameSite = 'strict' | 'lax' | 'none' | 'Strict' | 'Lax' | 'None' | boolean
/** Values accepted in the `Priority` attribute (Chrome extension). */
export type CookiePriority = 'low' | 'medium' | 'high' | 'Low' | 'Medium' | 'High'

/** `Set-Cookie` attributes (RFC 6265 / 6265bis). */
export interface CookieOptions {
  /** Seconds (safe integer). `<= 0` expires the cookie. Takes precedence over `expires`. */
  maxAge?: number
  /** Valid date between the years 1601 and 9999, emitted as IMF-fixdate. */
  expires?: Date
  /** `Domain` attribute. */
  domain?: string
  /** `Path` attribute. */
  path?: string
  /** `Secure` attribute. */
  secure?: boolean
  /** `HttpOnly` attribute. */
  httpOnly?: boolean
  /** CHIPS (`Partitioned`): requires `secure`. */
  partitioned?: boolean
  /** `true` means `Strict`; `'none'` requires `secure`. */
  sameSite?: CookieSameSite
  /** Chrome extension attribute. */
  priority?: CookiePriority
}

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

/** Options of `CookieSigner.sign`. */
export interface CookieSignOptions {
  /**
   * Validity on the server, in seconds (integer > 0). The expiration goes inside the
   * signed value (`value.expiresAt.mac`) and `unsign` refuses the cookie after it,
   * even if the browser (or a stolen backup) still sends it again. Capped at
   * `CookieSerializer.MAX_AGE` (400 days), like the `Max-Age` sent to the browser.
   */
  maxAge?: number
  /**
   * Exact expiration instant on the server (in the future; second precision,
   * rounded up). Alternative to `maxAge` (both together throw
   * `INVALID_OPTION`); used to re-issue a cookie keeping the original `expiresAt`.
   * Also capped at now + 400 days.
   */
  expiresAt?: Date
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
  /** Present when the cookie was signed with `maxAge` (expiration checked on the server). */
  readonly expiresAt?: Date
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
