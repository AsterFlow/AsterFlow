import type { AsterResponse } from '@asterflow/response'
import { BearerToken, JWTError, JWTErrorCodes, type JWTErrorCode } from '@asterflow/jwt'
import { AuthErrorCodes, DEFAULT_AUTH_CONFIG, type AuthErrorCode, type AuthPluginConfig, type AuthPublicCode } from '../types/auth'
import type { AuthStrategy } from './AuthStrategy'

const C = AuthErrorCodes

export interface AuthErrorDetails {
  /** Estratégias tentadas: uma entrada do `WWW-Authenticate` por estratégia no 401. */
  strategies?: readonly AuthStrategy<unknown>[]
  /** Estratégia responsável pela falha (recebe o `error=` do desafio). */
  strategy?: AuthStrategy<unknown>
  /** Escopos exigidos (parâmetro `scope` do 403 `insufficient_scope`). */
  scopes?: readonly string[]
  cause?: unknown
}

/**
 * Erro tipado da autenticação. `code` é interno; a resposta só expõe
 * `publicCode` com uma mensagem fixa, nunca detalhes da verificação.
 */
export class AuthError extends Error {
  override readonly name = 'AuthError'

  /** Código do `JWTError` equivalente (só UNAVAILABLE/CONFIG_INVALID/TOKEN_INVALID diferem de nome). */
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

  /** Status HTTP por código (derivado de `JWTError.STATUS`). */
  static readonly STATUS: Readonly<Record<AuthErrorCode, number>> = Object.fromEntries(
    Object.entries(AuthError.JWT_CODES).map(([code, jwt]) => [code, JWTError.STATUS[jwt]])
  ) as Record<AuthErrorCode, number>

  /** Mensagens fixas: as compartilhadas vêm de `JWTError.MESSAGES`; as de credencial são genéricas (não só JWT). */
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

  /** Converte qualquer erro em `AuthError` (desconhecidos viram `INTERNAL`). */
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
   * Resposta HTTP: `Cache-Control: no-store` (RFC 9111 §5.2.2.5: API key em header custom ou
   * cookie não aciona a regra de `Authorization` dos caches compartilhados), status, desafio e
   * `Retry-After` e corpo delegados a `JWTError.toResponse` (que decide quais status levam desafio),
   * com a lista de desafios por estratégia e código/mensagem do auth. `retryAfter` inválido (fora de
   * `delay-seconds`) omite o `Retry-After` e preserva um já definido. Desafio de estratégia inseguro
   * (CR/LF/NUL) lança `JWTError` `INTERNAL` (configuração inválida).
   */
  toResponse(response: AsterResponse, { realm, retryAfter = DEFAULT_AUTH_CONFIG.retryAfter }: Pick<AuthPluginConfig, 'realm' | 'retryAfter'>): AsterResponse {
    const publicCode = this.publicCode
    const message = AuthError.MESSAGES[publicCode]
    // `no-store` antes da delegação é intencional: se o desafio de estratégia for inseguro e
    // `JWTError.toResponse` lançar, o 500 que reutiliza esta resposta também deve sair sem cache.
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
   * Desafios por estratégia; `false` quando não há (o `applyHeaders` omite o header e
   * preserva um `WWW-Authenticate` já definido). Status que não levam desafio são filtrados
   * pelo próprio `applyHeaders`.
   */
  private challenges(realm: string, description: string): string[] | false {
    if (this.status === 401) {
      // 401 sempre leva `WWW-Authenticate` (RFC 9110 §15.5.2): sem estratégias, o Bearer sem `error=`.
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
