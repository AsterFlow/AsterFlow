import type { AsterRequest } from '@asterflow/request'
import type { AuthErrorCodes } from '../controllers/authErrorCodes'
import type { AuthStrategy } from '../controllers/AuthStrategy'

/**
 * Global user registry, augmented by the application:
 * `declare module '@asterflow/auth' { interface AuthRegister { user: MyUser } }`.
 */
export interface AuthRegister {}

/** Default user when nothing was registered. */
export type AuthDefaultUser = Record<string, unknown>

/** User of a registry (`{ user: U }`), or `AuthDefaultUser` if there is none. */
export type AuthResolveUser<Register> = Register extends { user: infer U extends object } ? U : AuthDefaultUser

/** Effective user: `AuthRegister['user']` or `AuthDefaultUser`. */
export type AuthUser = AuthResolveUser<AuthRegister>

/**
 * Ambient type of `request.user` (outside routes with `.auth()`): the
 * registered user, or `unknown` without a registry, so it does not clash with
 * `request.extend({ user: ... })` from other code.
 */
export type AuthAmbientUser = AuthResolveAmbientUser<AuthRegister>

/** `AuthAmbientUser` of an arbitrary registry (testable without augmenting the module). */
export type AuthResolveAmbientUser<Register> = Register extends { user: infer U extends object } ? U : unknown

/** Authentication data written to `request.auth`. */
export interface AuthInfo {
  /** Name of the strategy that authenticated. */
  strategy: string
  /** Roles of the authenticated user. */
  roles: readonly string[]
  /** Scopes granted to the credential. */
  scopes: readonly string[]
}

/** Result of a successful authentication. */
export interface AuthSuccess<User = AuthUser> extends AuthInfo {
  /** Authenticated user. */
  user: User
}

/** Configuration of the authentication plugin (`auth({...})`). */
export interface AuthPluginConfig {
  /** `realm` of the `WWW-Authenticate` challenges (default `'asterflow'`). */
  realm: string
  /** Registered strategies; the order is the order they are tried. */
  strategies: readonly AuthStrategy<unknown>[]
  /** Strategies used when the route does not give `strategies` (default: all). */
  defaultStrategies?: readonly string[]
  /** `Retry-After` (s) of the 503 when the key provider is down (default: `DEFAULT_AUTH_CONFIG.retryAfter`). */
  retryAfter?: number
}

/** Options of `.auth(options)` on a route (and of `AuthMiddleware`/`app.auth.authenticate`). */
export interface AuthRouteOptions<User = AuthUser> {
  /** Names of the strategies accepted on this route (default: `defaultStrategies` or all). */
  strategies?: readonly string[]
  /** Accepted roles: one is enough (403 without a challenge if none). */
  roles?: readonly string[]
  /** Required scopes: all of them (403 `insufficient_scope`). */
  scopes?: readonly string[]
  /** Without a credential the handler runs with `request.user` `undefined`; an invalid credential is still 401. */
  optional?: boolean
  /** Extra authorization: anything other than `true` answers 403; an exception is a server failure (500 `INTERNAL`, logged). */
  authorize?(user: User, request: AsterRequest): boolean | Promise<boolean>
}

/** Internal authentication error code (values of `AuthErrorCodes`). */
export type AuthErrorCode = typeof AuthErrorCodes[keyof typeof AuthErrorCodes]

/** Codes a strategy can return in `AuthResult.fail`. */
export type AuthFailureCode = Extract<AuthErrorCode, 'TOKEN_INVALID' | 'TOKEN_EXPIRED' | 'INVALID_REQUEST' | 'UNAVAILABLE' | 'INTERNAL'>

/** Public code (HTTP body): coarse on purpose, never reveals the exact reason. */
export type AuthPublicCode = Exclude<AuthErrorCode, 'CONFIG_INVALID'>

/** Extra parameters of a `WWW-Authenticate` challenge (RFC 6750 §3). */
export interface AuthChallengeParams {
  /** Error code of the challenge (`error=`). */
  error?: 'invalid_request' | 'invalid_token' | 'insufficient_scope'
  /** Readable description of the error (`error_description=`). */
  description?: string
  /** Required scopes (`scope=`). */
  scope?: string
}
