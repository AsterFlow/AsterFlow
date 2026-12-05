import type { AuthTokenReader } from '../types/tokenSource'
import { BearerToken, JWT, JWTError, JWTScope, type JWTPayload, type JWTPublicCode } from '@asterflow/jwt'
import type { AsterRequest } from '@asterflow/request'
import { AuthErrorCodes } from './AuthError'
import type { AuthChallengeParams, AuthFailureCode } from '../types/auth'
import { AuthError } from './AuthError'
import * as AuthResult from './AuthResult'
import type { AuthOutcome } from '../types/result'
import type { BearerStrategyOptions, BearerUserMapping } from '../types/strategy'
import { AuthStrategy } from './AuthStrategy'
import * as AuthTokenSource from './AuthTokenSource'

/** Internal auth code for each public JWT code. */
const FROM_JWT: Readonly<Partial<Record<JWTPublicCode, AuthFailureCode>>> = {
  TOKEN_EXPIRED: AuthErrorCodes.TOKEN_EXPIRED,
  INVALID_REQUEST: AuthErrorCodes.INVALID_REQUEST,
  JWKS_UNAVAILABLE: AuthErrorCodes.UNAVAILABLE,
  INTERNAL: AuthErrorCodes.INTERNAL
}

/** JWT Bearer (RFC 6750): all the cryptography belongs to `@asterflow/jwt`. */
export class BearerStrategy<P extends object = JWTPayload, User = P> extends AuthStrategy<User> {
  readonly name: string
  readonly scheme = 'Bearer'
  readonly jwt: JWT<P>
  override readonly sources: readonly AuthTokenReader[]
  readonly #options: BearerStrategyOptions<P, User>

  constructor(options: BearerStrategyOptions<P, User> & BearerUserMapping<P, User>) {
    super()
    this.name = options.name ?? 'bearer'
    this.jwt = options.jwt instanceof JWT ? options.jwt : new JWT<P>(options.jwt)
    this.sources = options.sources ?? [AuthTokenSource.authorization('Bearer')]
    this.#options = options
  }

  /** Imports the JWT keys; an invalid key, or none that can verify, fails `listen()`. */
  override async ready(): Promise<void> {
    if (!await this.jwt.canVerify()) {
      throw new AuthError(`Auth strategy "${this.name}" has no JWT verification key; configure secret, publicKey, privateKey, keys or jwks`, AuthErrorCodes.CONFIG_INVALID)
    }
  }

  /**
   * Reads the bearer token, verifies it and maps the payload to `User`.
   *
   * @remarks Payload cast (`as P & User`, a narrowing cast): without `toUser`, the
   * constructor's `BearerUserMapping` already guaranteed that `P` is assignable to
   * `User`, but that proof is not kept in the stored `#options` type.
   */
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

    let user: User | null | undefined | false
    try {
      user = this.#options.toUser ? await this.#options.toUser(payload, request) : payload as P & User
    } catch (error) {
      // The signature is fine: an `AuthError` keeps its code, any other exception is a server failure.
      return AuthResult.fromError(error)
    }
    return AuthResult.fromUser<User>(user, {
      // Left out when the user was looked up and has its own: the guard reads `user.roles`, and the token may be older than it.
      roles: this.#options.toUser && BearerStrategy.#hasRoles(user) ? undefined : BearerStrategy.roles(payload as JWTPayload, this.#options.rolesClaim ?? 'roles'),
      scopes: [...JWTScope.of(payload as JWTPayload)]
    })
  }

  override challenge(realm: string, params: AuthChallengeParams = {}): string {
    return BearerToken.challenge({ realm, ...params })
  }

  static #hasRoles(user: unknown): boolean {
    return typeof user === 'object' && user !== null && 'roles' in user && Array.isArray(user.roles)
  }

  /** Roles of a claim: array of strings or a space-separated string. */
  static roles(payload: JWTPayload, claim: string): string[] {
    const value = payload[claim]
    const list = typeof value === 'string' ? value.split(' ') : Array.isArray(value) ? value : []
    return list.filter((role): role is string => typeof role === 'string' && role !== '')
  }
}
