import type { AsterRequest } from '@asterflow/request'
import type { AsterResponse } from '@asterflow/response'
import { DEFAULT_AUTH_CONFIG } from './authConfig'
import { AuthErrorCodes } from './authErrorCodes'
import type { AuthPluginConfig, AuthRouteOptions, AuthSuccess, AuthUser } from '../types/auth'
import { AuthError } from './AuthError'
import { JWTError } from '@asterflow/jwt'
import { AuthResult } from './AuthResult'
import type { AuthFail } from '../types/result'
import type { AuthStrategy } from './AuthStrategy'
import type { AuthGuardRequiredResult, AuthGuardResult, AuthGuardRoute, AuthHookArgs, AuthLogger, AuthRequest } from '../types/guard'

const C = AuthErrorCodes

/**
 * Runs the strategies and the access rules. One instance per plugin
 * context: `app.auth`, the `onRequest` hook and the `AuthMiddleware` share it.
 */
export class AuthGuard {
  static readonly #instances = new WeakMap<object, AuthGuard>()

  /**
   * Logger used when none is given (e.g. an `AuthMiddleware` mounted with
   * a list of strategies): server failures go to `console.error`;
   * rejected credentials (debug) are dropped. Prefer passing `app.auth`.
   */
  static readonly defaultLogger: AuthLogger = {
    debug: () => {},
    error: (...args: unknown[]) => console.error('[asterflow:auth]', ...args)
  }

  readonly logger: AuthLogger

  /** Strategies by name, built on the first resolution (the config is complete by then). */
  #byName?: Map<string, AuthStrategy<unknown>>
  /** Resolved list per route options object: the hot path is a lookup. */
  readonly #resolved = new WeakMap<object, AuthStrategy<unknown>[]>()

  constructor(readonly config: AuthPluginConfig = DEFAULT_AUTH_CONFIG, logger: AuthLogger = AuthGuard.defaultLogger) {
    // RFC 9110 §10.2.3: delay-seconds = 1*DIGIT; an invalid config fails at creation, not on the 503.
    const { retryAfter } = config
    if (retryAfter !== undefined && !JWTError.isDelaySeconds(retryAfter)) {
      throw new TypeError(`auth: retryAfter must be a non-negative safe integer (got ${String(retryAfter)})`)
    }
    this.logger = logger
  }

  /** Same instance for the same context object (the first logger given stays). */
  static for(context: AuthPluginConfig, logger?: AuthLogger): AuthGuard {
    let guard = AuthGuard.#instances.get(context)
    if (!guard) {
      guard = new AuthGuard(context, logger)
      AuthGuard.#instances.set(context, guard)
    }
    return guard
  }

  /** `onRequest` logic: only acts on routes with `.auth(...)`; without a matched route (404) it does nothing. */
  static handle({ request, response, router, context, logger }: AuthHookArgs): Promise<AsterResponse | undefined> | undefined {
    const options = router?.definition.extensions.auth
    // No `.auth()`: a synchronous `undefined`, no promise allocated on unguarded routes.
    if (!options) return undefined
    return AuthGuard.for(context, logger).guard(request, response, options).then(AuthGuard.#denied)
  }

  /** Error response of a guard result (`undefined` when the request passes). */
  static #denied(result: AuthGuardResult<unknown>): AsterResponse | undefined {
    return result.denied
  }

  /** Strategies by name; an unknown name is a configuration error. */
  resolve(names?: readonly string[]): AuthStrategy<unknown>[] {
    const wanted = names ?? this.config.defaultStrategies
    if (!wanted) return [...this.config.strategies]
    const byName = this.#byName ??= new Map(this.config.strategies.map((strategy) => [strategy.name, strategy]))
    return wanted.map((name) => {
      const strategy = byName.get(name)
      if (!strategy) throw new AuthError(`Unknown auth strategy "${name}"`, C.CONFIG_INVALID)
      return strategy
    })
  }

  /** Validates the config against the routes: duplicated names, unknown or missing strategies fail at boot. */
  assertRoutes(routes: readonly AuthGuardRoute[]): void {
    const names = this.config.strategies.map((strategy) => strategy.name)
    const duplicate = names.find((name, index) => names.indexOf(name) !== index)
    if (duplicate !== undefined) throw new AuthError(`Duplicated auth strategy "${duplicate}"`, C.CONFIG_INVALID)
    this.#byName = undefined
    this.resolve()
    for (const { path, options } of routes) {
      if (this.#strategiesFor(options).length === 0) {
        throw new AuthError(`Route "${path}" uses .auth() but no auth strategy is configured`, C.CONFIG_INVALID)
      }
    }
  }

  /** Runs `ready()` of every strategy; the first failure is logged with its name and rejects. */
  async ready(): Promise<void> {
    await Promise.all(this.config.strategies.map(async (strategy) => {
      try {
        await strategy.ready()
      } catch (error) {
        this.logger.error('Auth strategy is not ready', error, { Strategy: strategy.name })
        throw error
      }
    }))
  }

  /**
   * Authenticates and authorizes. Returns the success, `undefined` (optional without
   * a credential) or throws `AuthError`. `skip` moves to the next strategy;
   * a success beats any failure; among failures the most severe wins
   * (unavailable/internal > malformed request > expired/invalid credential).
   */
  async authenticate<User = AuthUser>(incoming: AuthRequest, options: AuthRouteOptions<User> = {}): Promise<AuthSuccess<User> | undefined> {
    // `AuthRequest` is the same object without the private members of the class, which `Omit` drops from a handler `request`.
    const request = incoming as AsterRequest
    const strategies = this.#strategiesFor(options)
    let failure: { strategy: AuthStrategy<unknown>, result: AuthFail } | undefined

    for (const strategy of strategies) {
      let result
      try {
        result = AuthResult.checked(await strategy.authenticate(request))
      } catch (error) {
        // Logged only once below, as a server failure (`INTERNAL`).
        result = AuthResult.fromError(error)
      }
      if (result.status === 'skip') continue
      if (result.status === 'fail') {
        // Every server failure goes to the error log, even if another one is chosen.
        if (AuthResult.isServerFailure(result)) this.logger.error('Auth strategy failed', result.cause, { Strategy: strategy.name, Code: result.code })
        if (AuthResult.worst(failure?.result, result) === result) failure = { strategy, result }
        continue
      }

      const user = result.user as User
      const success: AuthSuccess<User> = {
        user,
        strategy: strategy.name,
        roles: result.roles ?? AuthGuard.list(user, 'roles'),
        scopes: result.scopes ?? AuthGuard.list(user, 'scopes')
      }
      await this.#authorize(success, request, options, strategy)
      return success
    }

    if (failure) {
      const { strategy, result } = failure
      this.logger.debug('Credentials rejected', { Strategy: strategy.name, Code: result.code, Path: request.getPathname() })
      throw new AuthError('Credentials rejected', result.code, { strategies, strategy, cause: result.cause })
    }
    if (options.optional) return undefined
    throw new AuthError('No credentials', C.TOKEN_MISSING, { strategies })
  }

  /**
   * `authenticate` + `request.extend` + error response: what the hook and the
   * middleware do. Routes that pass get `Cache-Control: private` (if the
   * handler does not set another one): the response depends on the credential.
   */
  guard<User = AuthUser>(request: AuthRequest, response: AsterResponse, options: AuthRouteOptions<User> & { optional?: false }): Promise<AuthGuardRequiredResult<User>>
  guard<User = AuthUser>(request: AuthRequest, response: AsterResponse, options: AuthRouteOptions<User>): Promise<AuthGuardResult<User>>
  async guard<User = AuthUser>(request: AuthRequest, response: AsterResponse, options: AuthRouteOptions<User>): Promise<AuthGuardResult<User>> {
    try {
      const success = await this.authenticate(request, options)
      if (response.getHeader('Cache-Control') === undefined) response.setHeader('Cache-Control', 'private')
      if (!success) return {}
      // Explicit object instead of a rest-spread: no hidden-class churn on the hot path.
      ;(request as AsterRequest).extend({ user: success.user, auth: { strategy: success.strategy, roles: success.roles, scopes: success.scopes } })
      return { success }
    } catch (error) {
      const authError = AuthError.from(error)
      // Strategy and authorize() failures were already logged at the source; here only config/bugs of the guard itself.
      if (authError.code === C.CONFIG_INVALID || !(error instanceof AuthError)) this.logger.error('Authentication failed', authError, { Code: authError.code })
      return { denied: authError.toResponse(response, this.config) }
    }
  }

  #strategiesFor(options: AuthGuardRoute['options']): AuthStrategy<unknown>[] {
    let strategies = this.#resolved.get(options)
    if (!strategies) {
      strategies = this.resolve(options.strategies)
      this.#resolved.set(options, strategies)
    }
    return strategies
  }

  async #authorize<User>(success: AuthSuccess<User>, request: AsterRequest, options: AuthRouteOptions<User>, strategy: AuthStrategy<unknown>): Promise<void> {
    if (options.roles && options.roles.length > 0 && !options.roles.some((role) => success.roles.includes(role))) {
      throw new AuthError('Missing role', C.FORBIDDEN)
    }
    if (options.scopes && options.scopes.length > 0 && !options.scopes.every((scope) => success.scopes.includes(scope))) {
      throw new AuthError('Insufficient scope', C.INSUFFICIENT_SCOPE, { strategy, scopes: options.scopes })
    }
    if (!options.authorize) return
    let allowed: boolean
    try {
      allowed = await options.authorize(success.user, request) === true
    } catch (error) {
      // An exception is a server failure (database down, bug), not a missing permission: logged 500.
      this.logger.error('auth authorize() threw', error)
      throw new AuthError('authorize() threw', C.INTERNAL, { cause: error })
    }
    if (!allowed) throw new AuthError('Authorization denied', C.FORBIDDEN)
  }

  /** `user[key]` when it is an array of strings. */
  private static list(user: unknown, key: 'roles' | 'scopes'): readonly string[] {
    const value = typeof user === 'object' && user !== null ? (user as Record<string, unknown>)[key] : undefined
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
  }
}
