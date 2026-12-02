import type { AsterRequest } from '@asterflow/request'
import { AuthErrorCodes } from './authErrorCodes'
import type { AuthUser } from '../types/auth'
import { AuthError } from './AuthError'
import { AuthResult } from './AuthResult'
import type { AuthOutcome } from '../types/result'
import type { ApiKeyStrategyOptions } from '../types/strategy'
import { AuthSecret } from './AuthSecret'
import { AuthStrategy } from './AuthStrategy'
import { AuthTokenSource } from './AuthTokenSource'

/** API key by header (or query, if enabled). */
export class ApiKeyStrategy<User = AuthUser> extends AuthStrategy<User> {
  readonly name: string
  readonly scheme: string
  override readonly sources: readonly AuthTokenSource[]
  readonly #secrets: AuthSecret
  readonly #users: readonly User[]
  readonly #validate: ApiKeyStrategyOptions<User>['validate']

  constructor(options: ApiKeyStrategyOptions<User>) {
    super()
    if (!options.keys && !options.validate) throw new TypeError('ApiKeyStrategy needs `keys` or `validate`')
    this.name = options.name ?? 'apiKey'
    this.scheme = options.scheme ?? 'ApiKey'
    this.sources = options.sources ?? ApiKeyStrategy.defaultSources(options)
    this.#secrets = new AuthSecret(Object.keys(options.keys ?? {}))
    this.#users = Object.values(options.keys ?? {})
    this.#validate = options.validate
  }

  async authenticate(request: AsterRequest): Promise<AuthOutcome<User>> {
    const key = this.readCredential(request)
    if (typeof key !== 'string') return key

    const index = this.#secrets.indexOf(key)
    if (index !== -1) return AuthResult.fromUser<User>(this.#users[index])
    if (!this.#validate) return AuthResult.fail(AuthErrorCodes.TOKEN_INVALID)

    try {
      return AuthResult.fromUser<User>(await this.#validate(key, request))
    } catch (error) {
      // An `AuthError` is a deliberate answer; anything else is the infrastructure behind `validate()`.
      return error instanceof AuthError ? AuthResult.fromError(error) : AuthResult.fail(AuthErrorCodes.UNAVAILABLE, error)
    }
  }

  private static defaultSources({ header = 'x-api-key', query = false }: ApiKeyStrategyOptions<unknown>): AuthTokenSource[] {
    const sources: AuthTokenSource[] = []
    if (header) sources.push(AuthTokenSource.header(header))
    if (query) sources.push(AuthTokenSource.query(query))
    return sources
  }
}
