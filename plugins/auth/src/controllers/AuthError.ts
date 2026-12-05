import type { AsterResponse } from '@asterflow/response'
import { BearerToken, JWTError, JWTErrorCodes, type JWTErrorCode } from '@asterflow/jwt'
import type { AuthErrorCode, AuthPluginConfig, AuthPublicCode } from '../types/auth'
import type { AuthStrategy } from './AuthStrategy'
import type { AuthErrorDetails } from '../types/error'

/** Internal authentication error codes. */
export const AuthErrorCodes = {
  TOKEN_MISSING: 'TOKEN_MISSING',
  TOKEN_INVALID: 'TOKEN_INVALID',
  TOKEN_EXPIRED: 'TOKEN_EXPIRED',
  INVALID_REQUEST: 'INVALID_REQUEST',
  INSUFFICIENT_SCOPE: 'INSUFFICIENT_SCOPE',
  FORBIDDEN: 'FORBIDDEN',
  UNAVAILABLE: 'UNAVAILABLE',
  CONFIG_INVALID: 'CONFIG_INVALID',
  INTERNAL: 'INTERNAL'
} as const

/** Default configuration of the authentication plugin. */
export const DEFAULT_AUTH_CONFIG: AuthPluginConfig & { retryAfter: number } = {
  realm: 'asterflow',
  strategies: [],
  retryAfter: 30
}

const C = AuthErrorCodes

/**
 * Typed authentication error. `code` is internal; the response only exposes
 * `publicCode` with a fixed message, never verification details.
 */
export class AuthError extends Error {
  override readonly name = 'AuthError'

  /** Equivalent `JWTError` code (only UNAVAILABLE/CONFIG_INVALID/TOKEN_INVALID differ in name). */
  static readonly JWT_CODES: Readonly<Record<AuthErrorCode, JWTErrorCode>> = {
    [C.TOKEN_MISSING]: JWTErrorCodes.TOKEN_MISSING,
    [C.TOKEN_INVALID]: JWTErrorCodes.TOKEN_MALFORMED,
    [C.TOKEN_EXPIRED]: JWTErrorCodes.TOKEN_EXPIRED,
    [C.INVALID_REQUEST]: JWTErrorCodes.INVALID_REQUEST,
    [C.INSUFFICIENT_SCOPE]: JWTErrorCodes.INSUFFICIENT_SCOPE,
    [C.FORBIDDEN]: JWTErrorCodes.FORBIDDEN,
    [C.UNAVAILABLE]: JWTErrorCodes.JWKS_UNAVAILABLE,
    [C.CONFIG_INVALID]: JWTErrorCodes.INTERNAL,
    [C.INTERNAL]: JWTErrorCodes.INTERNAL
  }

  /** HTTP status per code (derived from `JWTError.STATUS`). */
  static readonly STATUS: Readonly<Record<AuthErrorCode, number>> = Object.fromEntries(
    Object.entries(AuthError.JWT_CODES).map(([code, jwt]) => [code, JWTError.STATUS[jwt]])
  ) as Record<AuthErrorCode, number>

  /** Fixed messages: the shared ones come from `JWTError.MESSAGES`; the credential ones are generic (not only JWT). */
  static readonly MESSAGES: Readonly<Record<AuthPublicCode, string>> = {
    TOKEN_MISSING: JWTError.MESSAGES.TOKEN_MISSING,
    TOKEN_INVALID: 'The credentials are invalid',
    TOKEN_EXPIRED: 'The credentials expired',
    INVALID_REQUEST: JWTError.MESSAGES.INVALID_REQUEST,
    INSUFFICIENT_SCOPE: 'The credentials lack the required scope',
    FORBIDDEN: JWTError.MESSAGES.FORBIDDEN,
    UNAVAILABLE: JWTError.MESSAGES.JWKS_UNAVAILABLE,
    INTERNAL: JWTError.MESSAGES.INTERNAL
  }

  readonly strategies: readonly AuthStrategy<unknown>[]
  readonly strategy?: AuthStrategy<unknown>
  readonly scopes?: readonly string[]

  constructor(message: string, readonly code: AuthErrorCode, details: AuthErrorDetails = {}) {
    super(message, { cause: details.cause })
    this.strategies = details.strategies ?? []
    this.strategy = details.strategy
    this.scopes = details.scopes
  }

  /** Turns any error into an `AuthError` (unknown ones become `INTERNAL`). */
  static from(error: unknown): AuthError {
    return error instanceof AuthError ? error : new AuthError('Unexpected error', C.INTERNAL, { cause: error })
  }

  get status(): number {
    return AuthError.STATUS[this.code]
  }

  get publicCode(): AuthPublicCode {
    return this.code === C.CONFIG_INVALID ? C.INTERNAL : this.code
  }

  /**
   * HTTP response: `Cache-Control: no-store` (RFC 9111 §5.2.2.5: an API key in a custom header or
   * cookie does not trigger the `Authorization` rule of shared caches), status, challenge,
   * `Retry-After` and body delegated to `JWTError.toResponse` (which decides which statuses carry a challenge),
   * with the per-strategy challenge list and the auth code/message. An invalid `retryAfter` (outside
   * `delay-seconds`) omits `Retry-After` and keeps one already set. An unsafe strategy challenge
   * (CR/LF/NUL) throws a `JWTError` `INTERNAL` (invalid configuration).
   */
  toResponse(response: AsterResponse, { realm, retryAfter = DEFAULT_AUTH_CONFIG.retryAfter }: Pick<AuthPluginConfig, 'realm' | 'retryAfter'>): AsterResponse {
    const publicCode = this.publicCode
    const message = AuthError.MESSAGES[publicCode]
    // `no-store` before the delegation is intentional: if the strategy challenge is unsafe and
    // `JWTError.toResponse` throws, the 500 that reuses this response must also go out uncached.
    response.setHeader('Cache-Control', 'no-store')
    return new JWTError(this.message, AuthError.JWT_CODES[this.code]).toResponse(response, {
      realm,
      scopes: this.scopes,
      retryAfter,
      challenge: this.challenges(realm, message),
      publicCode,
      message
    })
  }

  /**
   * Per-strategy challenges; `false` when there are none (`applyHeaders` omits the header and
   * keeps a `WWW-Authenticate` already set). Statuses that carry no challenge are filtered
   * by `applyHeaders` itself.
   */
  private challenges(realm: string, description: string): string[] | false {
    if (this.status === 401) {
      // 401 always carries `WWW-Authenticate` (RFC 9110 §15.5.2): without strategies, Bearer without `error=`.
      if (this.strategies.length === 0) return [BearerToken.challenge({ realm })]
      return this.strategies.map((strategy) => strategy === this.strategy
        ? strategy.challenge(realm, { error: 'invalid_token', description })
        : strategy.challenge(realm))
    }
    if (!this.strategy) return false
    if (this.code !== C.INSUFFICIENT_SCOPE) return [this.strategy.challenge(realm, { error: 'invalid_request', description })]
    return [this.strategy.challenge(realm, { error: 'insufficient_scope', description, scope: this.scopes?.join(' ') })]
  }
}
