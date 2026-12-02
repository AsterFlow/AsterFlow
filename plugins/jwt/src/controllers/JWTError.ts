import { HttpErrorBody, type AsterResponse } from '@asterflow/response'
import type { JWTErrorCode, JWTErrorResponseOptions, JWTPublicError } from '../types/error'
import type { JWTPublicCode } from '../types/jwt'
import { AuthChallenge } from './AuthChallenge'
import { BearerToken } from './BearerToken'
import { JWTErrorCodes } from './JWTErrorCodes'

const C = JWTErrorCodes

/**
 * Typed JWT error. `code` is the exact reason (for logs and tests); the HTTP
 * response only exposes `publicCode` with a fixed message, without token data.
 */
export class JWTError extends Error {
  override readonly name = 'JWTError'

  /** HTTP status per code. */
  static readonly STATUS: Readonly<Record<JWTErrorCode, number>> = {
    [C.TOKEN_MISSING]: 401,
    [C.TOKEN_MALFORMED]: 401,
    [C.ALG_NOT_ALLOWED]: 401,
    [C.ALG_UNSUPPORTED]: 401,
    [C.SIGNATURE_INVALID]: 401,
    [C.TOKEN_EXPIRED]: 401,
    [C.TOKEN_NOT_YET_VALID]: 401,
    [C.TOKEN_TOO_OLD]: 401,
    [C.CLAIM_MISSING]: 401,
    [C.CLAIM_INVALID]: 401,
    [C.TYP_INVALID]: 401,
    [C.CRIT_UNSUPPORTED]: 401,
    [C.TOKEN_REVOKED]: 401,
    [C.KEY_NOT_FOUND]: 401,
    [C.JWKS_MULTIPLE_KEYS]: 401,
    [C.JWKS_UNAVAILABLE]: 503,
    [C.INVALID_REQUEST]: 400,
    [C.INSUFFICIENT_SCOPE]: 403,
    [C.FORBIDDEN]: 403,
    [C.KEY_INVALID]: 500,
    [C.KEY_TOO_SHORT]: 500,
    [C.KEY_ALG_MISMATCH]: 500,
    [C.SIGNING_KEY_MISSING]: 500,
    [C.PAYLOAD_INVALID]: 500,
    [C.INTERNAL]: 500
  }

  /** Public code per internal code. */
  static readonly PUBLIC: Readonly<Record<JWTErrorCode, JWTPublicCode>> = {
    [C.TOKEN_MISSING]: 'TOKEN_MISSING',
    [C.TOKEN_MALFORMED]: 'TOKEN_INVALID',
    [C.ALG_NOT_ALLOWED]: 'TOKEN_INVALID',
    [C.ALG_UNSUPPORTED]: 'TOKEN_INVALID',
    [C.SIGNATURE_INVALID]: 'TOKEN_INVALID',
    [C.TOKEN_EXPIRED]: 'TOKEN_EXPIRED',
    [C.TOKEN_NOT_YET_VALID]: 'TOKEN_INVALID',
    [C.TOKEN_TOO_OLD]: 'TOKEN_INVALID',
    [C.CLAIM_MISSING]: 'TOKEN_INVALID',
    [C.CLAIM_INVALID]: 'TOKEN_INVALID',
    [C.TYP_INVALID]: 'TOKEN_INVALID',
    [C.CRIT_UNSUPPORTED]: 'TOKEN_INVALID',
    [C.TOKEN_REVOKED]: 'TOKEN_INVALID',
    [C.KEY_NOT_FOUND]: 'TOKEN_INVALID',
    [C.JWKS_MULTIPLE_KEYS]: 'TOKEN_INVALID',
    [C.JWKS_UNAVAILABLE]: 'JWKS_UNAVAILABLE',
    [C.INVALID_REQUEST]: 'INVALID_REQUEST',
    [C.INSUFFICIENT_SCOPE]: 'INSUFFICIENT_SCOPE',
    [C.FORBIDDEN]: 'FORBIDDEN',
    [C.KEY_INVALID]: 'INTERNAL',
    [C.KEY_TOO_SHORT]: 'INTERNAL',
    [C.KEY_ALG_MISMATCH]: 'INTERNAL',
    [C.SIGNING_KEY_MISSING]: 'INTERNAL',
    [C.PAYLOAD_INVALID]: 'INTERNAL',
    [C.INTERNAL]: 'INTERNAL'
  }

  /** Fixed messages of the HTTP body (and of `error_description`): without `"` or `\`. */
  static readonly MESSAGES: Readonly<Record<JWTPublicCode, string>> = {
    TOKEN_MISSING: 'Authentication required',
    TOKEN_EXPIRED: 'The access token expired',
    TOKEN_INVALID: 'The access token is invalid',
    INVALID_REQUEST: 'Malformed authorization request',
    INSUFFICIENT_SCOPE: 'The access token lacks the required scope',
    FORBIDDEN: 'Access denied',
    JWKS_UNAVAILABLE: 'Authentication service unavailable',
    INTERNAL: 'Internal server error'
  }

  /** Default `Retry-After` (s) of the 503: the client does not retry right away during an IdP outage. */
  static readonly RETRY_AFTER = 30

  constructor(message: string, readonly code: JWTErrorCode, options?: { cause?: unknown }) {
    super(message, options)
  }

  /** Turns any error into a `JWTError` (unknown ones become `INTERNAL`). */
  static from(error: unknown): JWTError {
    return error instanceof JWTError ? error : new JWTError('Unexpected error', C.INTERNAL, { cause: error })
  }

  get status(): number {
    return JWTError.STATUS[this.code]
  }

  get publicCode(): JWTPublicCode {
    return JWTError.PUBLIC[this.code]
  }

  /** Status, public code and fixed message: what may go to the client. */
  toPublic(): JWTPublicError {
    const publicCode = this.publicCode
    return { status: this.status, publicCode, message: JWTError.MESSAGES[publicCode] }
  }

  /** Removes every control from the caller message: body and headers never get CR/LF/NUL. */
  static #clean(message: string): string {
    // eslint-disable-next-line no-control-regex
    return String(message).replace(/[\x00-\x1f\x7f]/g, '')
  }

  /**
   * Only status and headers (no body, no flush): 401 with `WWW-Authenticate: Bearer` (without `error`
   * when there was no credential), 400 `invalid_request`, 403 `insufficient_scope`, 503 with
   * `Retry-After` (RFC 9110 §10.2.3) and 500. Lets the caller send its own body.
   */
  applyHeaders(
    response: AsterResponse,
    { realm, scopes, retryAfter = JWTError.RETRY_AFTER, challenge, message: override, describe }: JWTErrorResponseOptions<string>
  ): AsterResponse {
    const { status } = this
    const message = describe && override !== undefined ? JWTError.#clean(override) : this.toPublic().message
    const suppress = challenge === false || (Array.isArray(challenge) && challenge.length === 0)
    const joined = challenge === undefined || challenge === false ? undefined : [challenge].flat().filter(entry => entry.trim() !== '').join(', ')
    // Blank entries are dropped (RFC 9110 §5.6.1: no empty elements in the list).
    // An explicit challenge that is empty or has CR/LF/NUL is a configuration error: throws before any write,
    // but only on the statuses that use the challenge (400, 401, 403 insufficient_scope); 503/500 go on normally.
    const custom = suppress ? undefined : joined
    const set = (generate: () => string) => {
      if (suppress) return
      if (custom !== undefined && !AuthChallenge.isSafe(custom)) {
        throw new JWTError('Unsafe WWW-Authenticate challenge', C.INTERNAL)
      }
      response.setHeader('WWW-Authenticate', custom ?? generate())
    }

    switch (status) {
    case 401: {
      const error = this.code === C.TOKEN_MISSING ? undefined : 'invalid_token'
      set(() => BearerToken.challenge({ realm, error, description: error && message }))
      break
    }
    case 400:
      set(() => BearerToken.challenge({ realm, error: 'invalid_request', description: message }))
      break
    case 403:
      // RFC 6750 §3.1: on 403 only `insufficient_scope` carries a challenge (custom or generated).
      if (this.code === C.INSUFFICIENT_SCOPE) {
        set(() => BearerToken.challenge({ realm, error: 'insufficient_scope', description: message, scope: scopes?.join(' ') }))
      }
      break
    case 503:
      if (JWTError.isDelaySeconds(retryAfter)) response.setHeader('Retry-After', String(retryAfter))
      break
    }
    return response.status(status)
  }

  /** Valid `delay-seconds` (RFC 9110 §10.2.3): safe integer >= 0. Single source of the check. */
  static isDelaySeconds(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) >= 0
  }

  /**
   * Full HTTP response (RFC 6750 §3): `applyHeaders()` and then the `HttpErrorBody` body, with
   * `publicCode`/`message` optionally replaced by the caller.
   */
  toResponse<P extends string = JWTPublicCode>(response: AsterResponse, options: JWTErrorResponseOptions<P>): AsterResponse {
    const { status, publicCode, message } = this.toPublic()
    const text = options.message === undefined ? message : JWTError.#clean(options.message)
    // Passes the already clean message: `#clean` is idempotent, so the second cleanup
    // done by `applyHeaders` (with `describe`) is harmless.
    const applied = options.message === undefined ? options : { ...options, message: text }
    return this.applyHeaders(response, applied).send(HttpErrorBody.create(status, options.publicCode === undefined ? publicCode : JWTError.#clean(options.publicCode), text))
  }
}
