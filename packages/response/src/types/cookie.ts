/** Attributes of `AsterResponse.setCookie(name, value, options)` (RFC 6265bis §4.1). */
export interface CookieOptions {
  /** Host that receives the cookie, with its subdomains; without it, only the current host. */
  domain?: string
  /** Path prefix that receives the cookie; without it, the directory of the request path. */
  path?: string
  /** Lifetime in seconds (integer); `0` or negative expires the cookie. Wins over `expires`. */
  maxAge?: number
  /** Expiration date. */
  expires?: Date
  /** Hides the cookie from scripts (`document.cookie`). */
  httpOnly?: boolean
  /** Sends the cookie only over HTTPS. */
  secure?: boolean
  /** Whether cross-site requests carry the cookie; `None` requires `secure`. */
  sameSite?: 'Strict' | 'Lax' | 'None'
  /** Keeps one copy per top-level site (CHIPS); requires `secure`. */
  partitioned?: boolean
  /** Eviction priority (Chromium). */
  priority?: 'Low' | 'Medium' | 'High'
}
