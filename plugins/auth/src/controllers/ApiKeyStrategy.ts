import type { AuthTokenReader } from '../types/tokenSource'
import { createHash, timingSafeEqual } from 'node:crypto'
import type { AsterRequest } from '@asterflow/request'
import { AuthErrorCodes } from './AuthError'
import type { AuthUser } from '../types/auth'
import { AuthError } from './AuthError'
import * as AuthResult from './AuthResult'
import type { AuthOutcome } from '../types/result'
import type { ApiKeyStrategyOptions } from '../types/strategy'
import { AuthStrategy } from './AuthStrategy'
import * as AuthTokenSource from './AuthTokenSource'

/** API key by header (or query, if enabled). */
export class ApiKeyStrategy<User = AuthUser> extends AuthStrategy<User> {
  readonly name: string
  readonly scheme: string
  override readonly sources: readonly AuthTokenReader[]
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

  private static defaultSources({ header = 'x-api-key', query = false }: ApiKeyStrategyOptions<unknown>): AuthTokenReader[] {
    const sources: AuthTokenReader[] = []
    if (header) sources.push(AuthTokenSource.header(header))
    if (query) sources.push(AuthTokenSource.query(query))
    return sources
  }
}

/**
 * Set of secrets compared in constant time (OWASP REST Security).
 * The SHA-256 digests of the stored secrets are computed once, in the
 * constructor; each lookup hashes the candidate exactly once.
 */
export class AuthSecret {
  readonly #digests: readonly Buffer[]

  constructor(secrets: readonly string[]) {
    this.#digests = secrets.map((secret) => AuthSecret.#digest(secret))
  }

  get size(): number {
    return this.#digests.length
  }

  /** Looks up `candidate` across all digests without exiting early; returns the index or `-1`. */
  indexOf(candidate: string): number {
    const digest = AuthSecret.#digest(candidate)
    let found = -1
    for (const [index, stored] of this.#digests.entries()) {
      if (timingSafeEqual(digest, stored) && found === -1) found = index
    }
    return found
  }

  /**
   * `true` if `a` and `b` are equal. Both sides are hashed with SHA-256 before
   * `timingSafeEqual`: different lengths neither throw nor leak the length.
   */
  static equals(a: string, b: string): boolean {
    return timingSafeEqual(AuthSecret.#digest(a), AuthSecret.#digest(b))
  }

  static #digest(value: string): Buffer {
    return createHash('sha256').update(value).digest()
  }
}
