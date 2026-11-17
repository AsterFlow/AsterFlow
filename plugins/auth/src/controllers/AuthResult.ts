import { AuthErrorCodes, type AuthFailureCode } from '../types/auth'
import { AuthError } from './AuthError'

/** Nenhuma credencial desta estratégia na requisição: tenta a próxima. */
export interface AuthSkip {
  status: 'skip'
}

/** Credencial presente e válida. Sem `roles`/`scopes`, o guard usa `user.roles`/`user.scopes` se forem arrays. */
export interface AuthPass<User> {
  status: 'success'
  user: User
  roles?: readonly string[]
  scopes?: readonly string[]
}

/** Credencial presente e rejeitada. `cause` só vai para o log, nunca para a resposta. */
export interface AuthFail {
  status: 'fail'
  code: AuthFailureCode
  cause?: unknown
}

export type AuthOutcome<User> = AuthSkip | AuthPass<User> | AuthFail

/**
 * Gravidade de cada falha: quando várias estratégias falham, vence a mais
 * grave (indisponibilidade/bug antes de requisição malformada, antes de credencial ruim).
 */
const SEVERITY: Readonly<Record<AuthFailureCode, number>> = {
  UNAVAILABLE: 4,
  INTERNAL: 4,
  INVALID_REQUEST: 3,
  TOKEN_EXPIRED: 2,
  TOKEN_INVALID: 1
}

/** Construtores do resultado de `AuthStrategy.authenticate`. */
export class AuthResult {
  static skip(): AuthSkip {
    return { status: 'skip' }
  }

  static success<User>(user: User, extra: { roles?: readonly string[], scopes?: readonly string[] } = {}): AuthPass<User> {
    return { status: 'success', user, ...extra }
  }

  static fail(code: AuthFailureCode, cause?: unknown): AuthFail {
    return cause === undefined ? { status: 'fail', code } : { status: 'fail', code, cause }
  }

  /**
   * Falha a partir de uma exceção: `AuthError` com código de falha mantém o
   * código; qualquer outra coisa é bug do servidor (`INTERNAL`, 500 logado).
   */
  static fromError(error: unknown): AuthFail {
    if (error instanceof AuthError && Object.hasOwn(SEVERITY, error.code)) return AuthResult.fail(error.code as AuthFailureCode, error)
    return AuthResult.fail(AuthErrorCodes.INTERNAL, error)
  }

  /** `true` se a falha indica problema do servidor (vai para o log de erro). */
  static isServerFailure(result: AuthFail): boolean {
    return SEVERITY[result.code] === SEVERITY.INTERNAL
  }

  /** A falha mais grave das duas (empate: a primeira). */
  static worst(current: AuthFail | undefined, next: AuthFail): AuthFail {
    return current && SEVERITY[current.code] >= SEVERITY[next.code] ? current : next
  }
}
