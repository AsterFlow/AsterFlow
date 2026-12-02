import type { JWTErrorCodes } from '../controllers/JWTErrorCodes'
import type { JWTPublicCode } from './jwt'

/** Detailed internal error code (log only; never goes to the HTTP body). */
export type JWTErrorCode = typeof JWTErrorCodes[keyof typeof JWTErrorCodes]

/** Public and safe view of a `JWTError` (never includes `error.message`). */
export interface JWTPublicError {
  /** HTTP status of the response. */
  status: number
  /** Public code of the HTTP body. */
  publicCode: JWTPublicCode
  /** Public and safe message of the body. */
  message: string
}

/** Options of `JWTError.toResponse()` and `applyHeaders()`: challenge, `Retry-After` and body of the error response. */
export interface JWTErrorResponseOptions<P extends string = JWTPublicCode> {
  /** Bearer challenge `realm`. */
  realm: string
  /** Scopes advertised in the challenge (`scope`). */
  scopes?: readonly string[]
  /**
   * `Retry-After` of the 503 in seconds (default `JWTError.RETRY_AFTER`). `false` does not write the header
   * and keeps one already set (e.g. by rate-limit). A number outside `delay-seconds` (RFC 9110
   * §10.2.3: safe integer >= 0) is also omitted, without throwing.
   */
  retryAfter?: number | false
  /**
   * Ready challenge (e.g. `AuthChallenge.build(...)`); an array is joined with `, ` (blank entries are
   * dropped). Replaces the generated Bearer on 400/401 and on 403 `INSUFFICIENT_SCOPE`. If the result
   * is empty (e.g. `''`, `['']`) or has CR/LF/NUL, throws a `JWTError` `INTERNAL` (configuration error)
   * before writing status or headers — only on the statuses that use the challenge (400, 401, 403
   * `INSUFFICIENT_SCOPE`); 503/500 ignore the challenge and go on normally — it never falls back to a Bearer (a scheme the resource may not
   * accept, RFC 9110 §11.6.1). `false` or `[]` omit `WWW-Authenticate`. On a 401 that violates RFC 9110
   * §15.5.2 (which requires the challenge): it is the caller's choice (e.g. a session/cookie 401 without an HTTP scheme).
   */
  challenge?: string | readonly string[] | false
  /** Replaces the body `publicCode` (accepts custom codes, e.g. `UNAVAILABLE`; controls are removed). */
  publicCode?: P
  /** Replaces the body message; controls (CR/LF/NUL...) are removed. */
  message?: string
  /**
   * Also uses `message` as the `error_description` of the generated Bearer (opt-in; default: fixed message).
   * Only takes effect together with `message`; without it the `error_description` stays the fixed message.
   */
  describe?: boolean
}
