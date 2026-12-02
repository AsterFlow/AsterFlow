import { AuthChallenge } from '@asterflow/jwt'
import type { AsterRequest } from '@asterflow/request'
import type { AuthChallengeParams, AuthUser } from '../types/auth'
import { AuthResult } from './AuthResult'
import type { AuthFail, AuthOutcome, AuthSkip } from '../types/result'
import type { AuthTokenSource } from './AuthTokenSource'

/**
 * Base of the strategies. `authenticate` returns `AuthResult.skip()` (no
 * credential), `AuthResult.success(user)` or `AuthResult.fail(code)`; throwing
 * counts as `fail('INTERNAL')` (500) and only the log receives the error.
 */
export abstract class AuthStrategy<User = AuthUser> {
  /** Identifier used in `.auth({ strategies: [...] })`. */
  abstract readonly name: string
  /** `WWW-Authenticate` scheme (`Bearer`, `ApiKey`, ...). */
  abstract readonly scheme: string
  /** Credential sources, in order of precedence (used by `readCredential`). */
  readonly sources: readonly AuthTokenSource[] = []

  /**
   * Called once per app in `listen()`: load keys or check the configuration here.
   * Throwing fails `listen()` instead of every request.
   */
  ready(): Promise<void> | void {}

  /** A `success` whose user is `null`, `undefined` or `false` is answered as an invalid credential. */
  abstract authenticate(request: AsterRequest): Promise<AuthOutcome<User>> | AuthOutcome<User>

  /**
   * Challenge of this scheme (RFC 9110 §11.6.1). The base only sends `realm`;
   * `BearerStrategy` adds the RFC 6750 `error`/`scope`.
   */
  challenge(realm: string, params?: AuthChallengeParams): string
  challenge(realm: string): string {
    return AuthChallenge.build(this.scheme, { realm })
  }

  /**
   * First credential of the `sources`: the string, `skip` if no source has a
   * value, or `fail` if a source threw (malformed/tampered).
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
