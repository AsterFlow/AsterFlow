import { AuthChallenge } from '@asterflow/jwt'
import type { AsterRequest } from '@asterflow/request'
import type { AuthChallengeParams, AuthUser } from '../types/auth'
import { AuthResult, type AuthFail, type AuthOutcome, type AuthSkip } from './AuthResult'
import type { AuthTokenSource } from './AuthTokenSource'

/**
 * Base das estratégias. `authenticate` devolve `AuthResult.skip()` (sem
 * credencial), `AuthResult.success(user)` ou `AuthResult.fail(code)`; lançar
 * conta como `fail('INTERNAL')` (500) e só o log recebe o erro.
 */
export abstract class AuthStrategy<User = AuthUser> {
  /** Identificador usado em `.auth({ strategies: [...] })`. */
  abstract readonly name: string
  /** Esquema do `WWW-Authenticate` (`Bearer`, `ApiKey`, ...). */
  abstract readonly scheme: string
  /** Fontes da credencial, em ordem de precedência (usadas por `readCredential`). */
  readonly sources: readonly AuthTokenSource[] = []

  abstract authenticate(request: AsterRequest): Promise<AuthOutcome<User>> | AuthOutcome<User>

  /**
   * Desafio deste esquema (RFC 9110 §11.6.1). A base só envia `realm`;
   * `BearerStrategy` acrescenta `error`/`scope` da RFC 6750.
   */
  challenge(realm: string, params?: AuthChallengeParams): string
  challenge(realm: string): string {
    return AuthChallenge.build(this.scheme, { realm })
  }

  /**
   * Primeira credencial das `sources`: a string, `skip` se nenhuma fonte tem
   * valor, ou `fail` se uma fonte lançou (malformada/adulterada).
   */
  protected readCredential(request: AsterRequest): string | AuthSkip | AuthFail {
    try {
      for (const source of this.sources) {
        const value = source.read(request)
        if (value !== undefined) return value
      }
    } catch (error) {
      return AuthResult.fromError(error)
    }
    return AuthResult.skip()
  }
}
