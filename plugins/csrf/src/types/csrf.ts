import type { AnyAsterRequest } from '@asterflow/request'
import type { CookieSameSite, CookieSignerOptions } from '@asterflow/cookie'
import type { CSRF_FAILURE_CODES } from '../controllers/CsrfFailures'

/** Token mode: signed cookie (stateless) or token kept in the session. */
export type CsrfMode = 'double-submit' | 'synchronizer'

/** `strict`: without `Origin` and without `Referer` it rejects; `lenient`: the token decides. */
export type CsrfOriginCheck = 'strict' | 'lenient'

/** Minimal session interface, detected at runtime; `Session` of `@asterflow/session` has every member. */
export interface CsrfSessionStore {
  /** Reads a value from the session. */
  get(key: string): unknown
  /** Writes a value to the session. */
  set(key: string, value: unknown): void
  /** Identifier the double-submit tokens are bound to. */
  readonly id?: string
  /** `false` when the next request will not find this session: its `id` is not used. */
  readonly isPersistent?: boolean
}

/** Options of `request.csrfRotate()`. */
export interface CsrfRotateOptions {
  /**
   * Identifier of the session that the next request will carry (double-submit). Needed
   * only with a `sessionId` that reads the incoming request, which still has the old one.
   */
  sessionId?: string
}

/** Attributes of the token cookie (double-submit). */
export interface CsrfCookieOptions {
  /** Default: `__Host-csrf` with `secure`, otherwise `csrf`. */
  name?: string
  /** Cookie path. */
  path?: string
  /** `SameSite` attribute (`none` is not allowed). */
  sameSite?: Exclude<CookieSameSite, boolean | 'none' | 'None'>
  /** Sends the cookie only over HTTPS. */
  secure?: boolean
  /** Hides the cookie from the browser JavaScript. */
  httpOnly?: boolean
  /** Seconds; without a value it is a browser session cookie. */
  maxAge?: number
}

/** Options a route can override with `.csrf({...})`. */
export interface CsrfRouteOptions {
  /** Header that carries the token. */
  header?: string
  /** Body field that carries the token; `false` turns body reading off. */
  bodyField?: string | false
  /** Exact origins or RegExps (always anchored whole: `^(?:...)$`). */
  trustedOrigins?: readonly (string | RegExp)[]
  /** Policy of the `Origin`/`Referer` check; `false` turns it off. */
  originCheck?: CsrfOriginCheck | false
  /** Rejects cross-site requests by the `Sec-Fetch-Site` header. */
  fetchMetadata?: boolean
}

/** Plugin config (`app.use(csrfPlugin, config)`). */
export interface CsrfConfig extends CsrfRouteOptions, CookieSignerOptions {
  /** Token mode. */
  mode?: CsrfMode
  /** Required in `double-submit` mode; `[0]` signs, all verify (rotation). At least 32 bytes each. */
  secrets?: string | readonly string[]
  /** Attributes of the token cookie (double-submit). */
  cookie?: CsrfCookieOptions
  /** Safe methods (RFC 9110 §9.2.1) that are never checked. */
  ignoredMethods?: readonly string[]
  /**
   * Session identifier the double-submit token is bound to (HMAC). Default: the ID of
   * `request.session()` when `@asterflow/session` is registered (and the session is saved).
   */
  sessionId?: (request: AnyAsterRequest) => string | undefined | Promise<string | undefined>
  /**
   * Accepts double-submit tokens that are only signed, not bound to a session: no warning
   * without `sessionId`, and the session is never loaded to bind them. Use it only if
   * nobody can plant cookies on the domain.
   */
  allowUnboundTokens?: boolean
  /**
   * Public origin(s) of the app itself (`https://app.example.com`). With it the
   * comparison is by full origin (scheme + host + port, RFC 6454); without
   * it, fallback: only host:port of the `Host` header.
   */
  selfOrigin?: string | readonly string[]
  /** Resolves the session of the `synchronizer` mode; default: `request.session()` or an object with `get`/`set` at `request.session`. */
  session?: (request: AnyAsterRequest) => CsrfSessionStore | undefined | Promise<CsrfSessionStore | undefined>
  /** Key of the token in the session (`synchronizer` mode). */
  sessionKey?: string
  /** Random bytes of the token. */
  tokenBytes?: number
  /**
   * Limit (bytes) of the body read done to find the token. It never raises the app limit. A body above the limit (including chunked, counted in bytes)
   * or already delivered as a stream is not inspected: the token must come in the header.
   */
  maxBodyBytes?: number
  /**
   * Masks the token returned by `csrfToken()` on every call
   * (`base64url(pad + token XOR pad)`, like Django/OWASP) to mitigate BREACH
   * when the token goes into a compressed HTTPS page. The plugin unmasks it before
   * comparing; unmasked tokens are still accepted.
   */
  mask?: boolean
}

/** Stable code of a CSRF rejection (value of `CSRF_FAILURE_CODES`). */
export type CsrfFailureCode = typeof CSRF_FAILURE_CODES[keyof typeof CSRF_FAILURE_CODES]

/** Reason of a rejection (becomes `HttpErrorBody.create(status, code, message)`). */
export interface CsrfFailure {
  /** HTTP status of the response. */
  readonly status: 403 | 500
  /** Stable code of the rejection. */
  readonly code: CsrfFailureCode
  /** Readable message of the rejection. */
  readonly message: string
}

/** Codes of `CsrfError` (configuration/usage). */
export type CsrfErrorCode = 'SECRET_MISSING' | 'SESSION_MISSING' | 'INVALID_CONFIG' | 'STATE_MISSING'

/** Config keys that always have a default value. */
export type CsrfDefaultKeys = 'mode' | 'header' | 'bodyField' | 'ignoredMethods' | 'trustedOrigins' | 'fetchMetadata' | 'originCheck' | 'sessionKey' | 'tokenBytes' | 'maxBodyBytes' | 'mask'

/** Default config values (all present, read-only). */
export type CsrfDefaults = Readonly<Required<Pick<CsrfConfig, CsrfDefaultKeys>>>
