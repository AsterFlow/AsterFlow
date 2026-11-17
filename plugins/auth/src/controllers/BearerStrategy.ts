import { BearerToken, JWT, JWTError, JWTScope, type JWTOptions, type JWTPayload, type JWTPublicCode, type JWTVerifyOptions } from '@asterflow/jwt'
import type { AsterRequest } from '@asterflow/request'
import { AuthErrorCodes, type AuthChallengeParams, type AuthFailureCode } from '../types/auth'
import { AuthResult, type AuthOutcome } from './AuthResult'
import { AuthStrategy } from './AuthStrategy'
import { AuthTokenSource } from './AuthTokenSource'

export interface BearerStrategyOptions<P extends object, User> {
  /** Nome da estratégia (padrão `'bearer'`). */
  name?: string
  /** Instância de `JWT` (compartilhável com `app.jwt`) ou opções para criar uma. */
  jwt: JWT<P> | JWTOptions
  /** Fontes em ordem de precedência (padrão: só o header `Authorization: Bearer`). */
  sources?: readonly AuthTokenSource[]
  /** Sobrescritas de `verify()` (ex.: `audience`, `issuer`). */
  verify?: JWTVerifyOptions
  /** Monta o usuário a partir do payload verificado (padrão: o próprio payload). */
  toUser?(payload: P, request: AsterRequest): User | Promise<User>
  /** Claim com os papéis: array ou string separada por espaço (padrão `'roles'`). */
  rolesClaim?: string
}

/**
 * `toUser` é obrigatório quando `User` não aceita o próprio payload: sem ele,
 * `request.user` seria o payload cru tipado como outra coisa.
 */
export type BearerUserMapping<P extends object, User> = [P] extends [User]
  ? unknown
  : { toUser(payload: P, request: AsterRequest): User | Promise<User> }

/** Código interno da auth para cada código público do JWT. */
const FROM_JWT: Readonly<Partial<Record<JWTPublicCode, AuthFailureCode>>> = {
  TOKEN_EXPIRED: AuthErrorCodes.TOKEN_EXPIRED,
  INVALID_REQUEST: AuthErrorCodes.INVALID_REQUEST,
  JWKS_UNAVAILABLE: AuthErrorCodes.UNAVAILABLE,
  INTERNAL: AuthErrorCodes.INTERNAL
}

/** JWT Bearer (RFC 6750): toda a criptografia é do `@asterflow/jwt`. */
export class BearerStrategy<P extends object = JWTPayload, User = P> extends AuthStrategy<User> {
  readonly name: string
  readonly scheme = 'Bearer'
  readonly jwt: JWT<P>
  override readonly sources: readonly AuthTokenSource[]
  readonly #options: BearerStrategyOptions<P, User>

  constructor(options: BearerStrategyOptions<P, User> & BearerUserMapping<P, User>) {
    super()
    this.name = options.name ?? 'bearer'
    this.jwt = options.jwt instanceof JWT ? options.jwt : new JWT<P>(options.jwt)
    this.sources = options.sources ?? [AuthTokenSource.authorization('Bearer')]
    this.#options = options
  }

  async authenticate(request: AsterRequest): Promise<AuthOutcome<User>> {
    const token = this.readCredential(request)
    if (typeof token !== 'string') return token

    let payload: P
    try {
      payload = (await this.jwt.verify(token, this.#options.verify)).payload
    } catch (error) {
      const jwtError = JWTError.from(error)
      return AuthResult.fail(FROM_JWT[jwtError.publicCode] ?? AuthErrorCodes.TOKEN_INVALID, jwtError)
    }

    let user: User
    try {
      user = this.#options.toUser ? await this.#options.toUser(payload, request) : payload as unknown as User // sem toUser, BearerUserMapping garante P assignável a User
    } catch (error) {
      // Assinatura já verificada: falha aqui é do servidor, não da credencial.
      return AuthResult.fail(AuthErrorCodes.INTERNAL, error)
    }
    return AuthResult.success(user, {
      roles: BearerStrategy.roles(payload as JWTPayload, this.#options.rolesClaim ?? 'roles'),
      scopes: [...JWTScope.of(payload as JWTPayload)]
    })
  }

  override challenge(realm: string, params: AuthChallengeParams = {}): string {
    return BearerToken.challenge({ realm, ...params })
  }

  /** Papéis de um claim: array de strings ou string separada por espaço. */
  static roles(payload: JWTPayload, claim: string): string[] {
    const value = payload[claim]
    const list = typeof value === 'string' ? value.split(' ') : Array.isArray(value) ? value : []
    return list.filter((role): role is string => typeof role === 'string' && role !== '')
  }
}
