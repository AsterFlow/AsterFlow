import type { HookArgs } from '@asterflow/plugin'
import type { AsterResponse } from '@asterflow/response'
import type { RouteEntry } from '@asterflow/router'
import type { JWTPayload, JWTRouteOptions } from '../types/jwt'
import { BearerToken } from './BearerToken'
import { JWTError } from './JWTError'
import { JWTScope } from './JWTScope'
import type { JWTGuardContext, JWTSetupArgs } from '../types/guard'
import type { JWTPluginProps } from '../types/jwt'
import { JWTErrorCodes } from './JWTErrorCodes'

const C = JWTErrorCodes

/** Hook arguments read by `JWTGuard.handle`. */
type JWTGuardArgs = Pick<HookArgs<JWTPluginProps, 'onRequest'>, 'request' | 'response' | 'router' | 'logger'> & { context: JWTGuardContext }

/** `onRequest` logic: only acts on routes with `.jwt(...)`. */
export class JWTGuard {
  /**
   * Fails `listen()` when a route uses `.jwt()` and the plugin has no verification key
   * (same as an invalid PEM: fails at boot, not with a 401 on every request).
   *
   * @throws {JWTError} `KEY_INVALID` listing the guarded routes.
   */
  static async register({ instance, context }: JWTSetupArgs): Promise<void> {
    const guarded = instance.routes.list().filter(JWTGuard.#isGuarded)
    if (guarded.length > 0 && !await context.jwt.canVerify()) {
      throw new JWTError(
        `Routes use .jwt() but the jwt plugin has no verification key (${guarded.map(JWTGuard.#routePath).join(', ')}); configure secret, publicKey, privateKey, keys or jwks`,
        C.KEY_INVALID
      )
    }
  }

  /** Whether a route declares `.jwt()`. */
  static #isGuarded(entry: RouteEntry): boolean {
    return entry.definition.extensions.jwt !== undefined
  }

  /** Path of a route entry. */
  static #routePath(entry: RouteEntry): string {
    return entry.path
  }

  /**
   * No shortcut for CORS preflight: the route lookup is per method, so the guard
   * only sees an `OPTIONS` when the `OPTIONS` route itself asked for `.jwt()`, and that
   * must be honored. Answering preflights is the CORS plugin's job.
   *
   * Routes without `.jwt()` get a synchronous `undefined` (no promise allocated).
   */
  static handle(args: JWTGuardArgs): Promise<AsterResponse | undefined> | undefined {
    const options = args.router?.definition.extensions.jwt
    return options ? JWTGuard.#guard(args, options) : undefined
  }

  /** Authenticates a guarded route; resolves to the error response or `undefined` (pass). */
  static async #guard({ request, response, logger, context }: JWTGuardArgs, options: JWTRouteOptions<JWTPayload>): Promise<AsterResponse | undefined> {
    try {
      // The response depends on the credential, and a cookie does not trigger the `Authorization` rule of shared caches.
      if (response.getHeader('Cache-Control') === undefined) response.setHeader('Cache-Control', 'private')
      const cookie = options.cookie ?? context.cookie
      const credential = BearerToken.fromHeaders(request.getHeaders(), cookie)
      if (!credential) {
        if (options.optional) return undefined
        throw new JWTError('No credentials', C.TOKEN_MISSING)
      }

      const { payload: claims } = await context.jwt.verify(credential.token, options.verify)
      if (options.scopes && options.scopes.length > 0 && !JWTScope.hasAll(claims, options.scopes)) {
        throw new JWTError('Insufficient scope', C.INSUFFICIENT_SCOPE)
      }
      if (options.authorize && !await JWTGuard.#authorize(options.authorize, claims, request)) {
        throw new JWTError('Authorization denied', C.FORBIDDEN)
      }

      request.extend({ jwt: claims })
      return undefined
    } catch (error) {
      const jwtError = JWTError.from(error)
      // Only the internal code goes to the log; never the token.
      if (jwtError.status >= 500) logger.error('JWT verification failed', jwtError, { Code: jwtError.code })
      else logger.debug('JWT rejected', { Code: jwtError.code, Path: request.getPathname() })
      response.setHeader('Cache-Control', 'no-store')
      return jwtError.toResponse(response, { realm: context.realm, scopes: options.scopes })
    }
  }

  /** An exception is a server failure (database down, bug), not a missing permission: logged 500, like `@asterflow/auth`. */
  static async #authorize(authorize: NonNullable<JWTRouteOptions<JWTPayload>['authorize']>, payload: JWTPayload, request: JWTGuardArgs['request']): Promise<boolean> {
    try {
      return await authorize(payload, request) === true
    } catch (cause) {
      throw new JWTError('authorize() threw', C.INTERNAL, { cause })
    }
  }
}
