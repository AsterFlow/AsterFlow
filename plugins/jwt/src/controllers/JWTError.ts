import { HttpErrorBody, type AsterResponse } from '@asterflow/response'
import { errors } from 'jose'
import type { JWTErrorCode, JWTErrorResponseOptions, JWTPublicError } from '../types/error'
import type { JWTPublicCode } from '../types/jwt'
import { AuthChallenge } from './AuthChallenge'
import { BearerToken } from './BearerToken'

/** Removes control characters: body and headers never get CR/LF/NUL. */
// eslint-disable-next-line no-control-regex
const clean = (text: string) => String(text).replace(/[\x00-\x1f\x7f]/g, '')

/**
 * Typed JWT error. `code` is the exact reason (for logs and tests); the HTTP
 * response only exposes `publicCode` with a fixed message, without token data.
 */
export class JWTError extends Error {
  override readonly name = 'JWTError'

  /** HTTP status per code; its keys are the codes. */
  static readonly STATUS = {
    TOKEN_MISSING: 401,
    TOKEN_INVALID: 401,
    TOKEN_EXPIRED: 401,
    JWKS_UNAVAILABLE: 503,
    INVALID_REQUEST: 400,
    INSUFFICIENT_SCOPE: 403,
    FORBIDDEN: 403,
    KEY_INVALID: 500,
    SIGNING_KEY_MISSING: 500,
    PAYLOAD_INVALID: 500,
    INTERNAL: 500
  } as const satisfies Record<string, number>

  /** Fixed messages of the HTTP body (and of `error_description`). */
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

  constructor(message: string, readonly code: JWTErrorCode, options?: { cause?: unknown }) {
    super(message, options)
  }

  /**
   * Any error -> `JWTError`. A `jose` error is `TOKEN_EXPIRED`, `JWKS_UNAVAILABLE` (remote set timed
   * out or invalid) or `TOKEN_INVALID`; any other error gets `fallback`. The original is the `cause`.
   */
  static from(error: unknown, fallback: JWTErrorCode = 'INTERNAL'): JWTError {
    if (error instanceof JWTError) return error
    if (!(error instanceof errors.JOSEError)) return new JWTError(error instanceof Error && fallback !== 'INTERNAL' ? error.message : 'Unexpected error', fallback, { cause: error })
    const code = error.code === 'ERR_JWT_EXPIRED'
      ? 'TOKEN_EXPIRED'
      : error.code === 'ERR_JWKS_TIMEOUT' || error.code === 'ERR_JWKS_INVALID' || (error.code === 'ERR_JOSE_GENERIC' && /JSON Web Key Set/.test(error.message)) ? 'JWKS_UNAVAILABLE' : 'TOKEN_INVALID'
    return new JWTError(error.message, code, { cause: error })
  }

  get status(): number {
    return JWTError.STATUS[this.code]
  }

  /** The code itself, except server-side failures (key, payload), which are all `INTERNAL`. */
  get publicCode(): JWTPublicCode {
    return this.status === 500 ? 'INTERNAL' : this.code as JWTPublicCode
  }

  /** Status, public code and fixed message: what may go to the client. */
  toPublic(): JWTPublicError {
    const publicCode = this.publicCode
    return { status: this.status, publicCode, message: JWTError.MESSAGES[publicCode] }
  }

  /**
   * RFC 6750 §3 response: 401 with `WWW-Authenticate: Bearer` (no `error` without a credential),
   * 400 `invalid_request`, 403 `insufficient_scope`, 503 with `Retry-After` and 500, then the
   * `HttpErrorBody` body with `publicCode`/`message` optionally replaced.
   */
  toResponse<P extends string = JWTPublicCode>(
    response: AsterResponse,
    { realm, scopes, retryAfter = 30, challenge, publicCode, message, describe }: JWTErrorResponseOptions<P>
  ): AsterResponse {
    const view = this.toPublic()
    const text = message === undefined ? view.message : clean(message)
    const description = describe ? text : view.message
    const status = view.status
    // Blank entries are dropped (RFC 9110 §5.6.1); `false` or an empty list send no challenge.
    const custom = challenge === undefined || challenge === false ? undefined : [challenge].flat().filter(entry => entry.trim() !== '').join(', ')
    const set = (error?: Parameters<typeof BearerToken.challenge>[0]['error'], scope?: string) => {
      if (challenge === false || (Array.isArray(challenge) && challenge.length === 0)) return
      if (custom !== undefined && !AuthChallenge.isSafe(custom)) throw new JWTError('Unsafe WWW-Authenticate challenge', 'INTERNAL')
      response.setHeader('WWW-Authenticate', custom ?? BearerToken.challenge({ realm, error, description: error && description, scope }))
    }

    if (status === 401) set(this.code === 'TOKEN_MISSING' ? undefined : 'invalid_token')
    else if (status === 400) set('invalid_request')
    // RFC 6750 §3.1: on 403 only `insufficient_scope` carries a challenge.
    else if (this.code === 'INSUFFICIENT_SCOPE') set('insufficient_scope', scopes?.join(' '))
    else if (status === 503 && Number.isSafeInteger(retryAfter) && (retryAfter as number) >= 0) response.setHeader('Retry-After', String(retryAfter))
    return response.status(status).send(HttpErrorBody.create(status, publicCode === undefined ? view.publicCode : clean(publicCode), text))
  }
}
