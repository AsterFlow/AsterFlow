import type { JWT, JWTOptions, JWTVerifyOptions } from '@asterflow/jwt'
import type { AsterRequest } from '@asterflow/request'
import type { AuthTokenSource } from '../controllers/AuthTokenSource'

/** What a user lookup may return: the user, or `null`, `undefined` or `false` when there is none. */
export type AuthLookup<User> = User | null | undefined | false | Promise<User | null | undefined | false>

/** Options of `BearerStrategy`. */
export interface BearerStrategyOptions<P extends object, User> {
  /** Strategy name (default `'bearer'`). */
  name?: string
  /** `JWT` instance (shareable with `app.jwt`) or options to create one. */
  jwt: JWT<P> | JWTOptions
  /** Sources in order of precedence (default: only the `Authorization: Bearer` header). */
  sources?: readonly AuthTokenSource[]
  /** `verify()` overrides (e.g. `audience`, `issuer`). */
  verify?: JWTVerifyOptions
  /**
   * Builds the user from the verified payload (default: the payload itself).
   * `null`, `undefined` or `false` (deleted or blocked user) answers 401. Throw an
   * `AuthError` to pick another code; any other exception is a server failure (500).
   */
  toUser?(payload: P, request: AsterRequest): AuthLookup<User>
  /**
   * Claim with the roles: array or space-separated string (default `'roles'`). Not read when
   * `toUser()` returns a user with a `roles` array: the current roles win over the token.
   */
  rolesClaim?: string
}

/**
 * `toUser` is required when `User` does not accept the payload itself: without it,
 * `request.user` would be the raw payload typed as something else.
 */
export type BearerUserMapping<P extends object, User> = [P] extends [User]
  ? unknown
  : { toUser(payload: P, request: AsterRequest): AuthLookup<User> }

/** Options of `ApiKeyStrategy`. */
export interface ApiKeyStrategyOptions<User> {
  /** Strategy name (default `'apiKey'`). */
  name?: string
  /** Scheme announced in `WWW-Authenticate` (default `'ApiKey'`). */
  scheme?: string
  /** Header read (default `'x-api-key'`; `false` turns it off). */
  header?: string | false
  /** Query parameter (default `false`: off, the key should not go in the URL). */
  query?: string | false
  /** Explicit sources; when given, `header`/`query` are ignored. */
  sources?: readonly AuthTokenSource[]
  /** Static keys → user, compared in constant time (no early exit). */
  keys?: Readonly<Record<string, User>>
  /**
   * Dynamic validation (database, cache): `null`, `undefined` or `false` rejects (401).
   * An `AuthError` keeps its code; any other exception is an infrastructure failure:
   * 503 with `Retry-After` and an error log.
   */
  validate?(key: string, request: AsterRequest): AuthLookup<User>
}
