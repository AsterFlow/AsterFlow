import type { HookArgs, PluginLogger } from '@asterflow/plugin'
import type { AsterRequest } from '@asterflow/request'
import type { AsterResponse } from '@asterflow/response'
import { AuthErrorCodes, DEFAULT_AUTH_CONFIG, type AuthPluginConfig, type AuthRouteOptions, type AuthSuccess, type AuthUser } from '../types/auth'
import { AuthError } from './AuthError'
import { JWTError } from '@asterflow/jwt'
import { AuthResult, type AuthFail } from './AuthResult'
import type { AuthStrategy } from './AuthStrategy'

const C = AuthErrorCodes

/** Logger mínimo usado pelo guard (o do plugin, o informado ao middleware ou `AuthGuard.defaultLogger`). */
export type AuthLogger = Pick<PluginLogger, 'debug' | 'error'>

/**
 * Argumentos do `onRequest` que o guard usa. Estrutural (em vez de
 * `HookArgs<AnyAsterflow, ...>`) para os tipos publicados não dependerem de `asterflow`.
 */
export type AuthHookArgs = Pick<HookArgs<never, AuthPluginConfig>, 'request' | 'response' | 'router' | 'context' | 'logger'>

/** Rota protegida, como `assertRoutes` a recebe (só o nome e as estratégias importam). */
export interface AuthGuardRoute {
  path: string
  options: Pick<AuthRouteOptions<never>, 'strategies'>
}

/** Resultado de `guard()`: resposta de erro pronta, ou o sucesso (ausente em rota opcional sem credencial). */
export type AuthGuardResult<User> = { denied: AsterResponse } | { denied?: undefined, success?: AuthSuccess<User> }

/** Resultado de `guard()` em rota não opcional: sem `denied`, o sucesso está sempre presente. */
export type AuthGuardRequiredResult<User> = { denied: AsterResponse } | { denied?: undefined, success: AuthSuccess<User> }

/**
 * Executa as estratégias e as regras de acesso. Uma instância por contexto
 * do plugin: `app.auth`, o hook `onRequest` e o `AuthMiddleware` compartilham.
 */
export class AuthGuard {
  static readonly #instances = new WeakMap<object, AuthGuard>()

  /**
   * Logger usado quando nenhum é informado (ex.: `AuthMiddleware` montado com
   * uma lista de estratégias): falhas de servidor vão para `console.error`;
   * credenciais rejeitadas (debug) são descartadas. Prefira passar `app.auth`.
   */
  static readonly defaultLogger: AuthLogger = {
    debug: () => {},
    error: (...args: unknown[]) => console.error('[asterflow:auth]', ...args)
  }

  readonly logger: AuthLogger

  /** Estratégias por nome, montado na primeira resolução (a config já está completa). */
  #byName?: Map<string, AuthStrategy<unknown>>
  /** Lista resolvida por objeto de opções da rota: o caminho quente é um lookup. */
  readonly #resolved = new WeakMap<object, AuthStrategy<unknown>[]>()

  constructor(readonly config: AuthPluginConfig = DEFAULT_AUTH_CONFIG, logger: AuthLogger = AuthGuard.defaultLogger) {
    // RFC 9110 §10.2.3: delay-seconds = 1*DIGIT; config inválida falha na criação, não no 503.
    const { retryAfter } = config
    if (retryAfter !== undefined && !JWTError.isDelaySeconds(retryAfter)) {
      throw new TypeError(`auth: retryAfter must be a non-negative safe integer (got ${String(retryAfter)})`)
    }
    this.logger = logger
  }

  /** Mesma instância para o mesmo objeto de contexto (o primeiro logger informado fica). */
  static for(context: AuthPluginConfig, logger?: AuthLogger): AuthGuard {
    let guard = AuthGuard.#instances.get(context)
    if (!guard) {
      guard = new AuthGuard(context, logger)
      AuthGuard.#instances.set(context, guard)
    }
    return guard
  }

  /** Lógica do `onRequest`: só age em rotas com `.auth(...)`; sem rota casada (404) não faz nada. */
  static async handle({ request, response, router, context, logger }: AuthHookArgs): Promise<AsterResponse | undefined> {
    const options = router?.route.extensions.auth
    if (!options) return undefined
    // HookArgs.request é AsterRequest<Runtime>; o tipo público usa o padrão (ver coreRequests).
    const result = await AuthGuard.for(context, logger).guard(request as AsterRequest, response, options)
    return result.denied
  }

  /** Estratégias por nome; nome desconhecido é erro de configuração. */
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

  /** Valida a config contra as rotas: nomes duplicados, estratégias desconhecidas ou ausentes falham no boot. */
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

  /**
   * Autentica e autoriza. Devolve o sucesso, `undefined` (opcional sem
   * credencial) ou lança `AuthError`. `skip` passa para a próxima estratégia;
   * um sucesso vence qualquer falha; entre falhas vence a mais grave
   * (indisponível/interno > requisição malformada > credencial expirada/inválida).
   */
  async authenticate<User = AuthUser>(request: AsterRequest, options: AuthRouteOptions<User> = {}): Promise<AuthSuccess<User> | undefined> {
    const strategies = this.#strategiesFor(options)
    let failure: { strategy: AuthStrategy<unknown>, result: AuthFail } | undefined

    for (const strategy of strategies) {
      let result
      try {
        result = await strategy.authenticate(request)
      } catch (error) {
        // Logada uma única vez abaixo, como falha de servidor (`INTERNAL`).
        result = AuthResult.fromError(error)
      }
      if (result.status === 'skip') continue
      if (result.status === 'fail') {
        // Toda falha de servidor vai para o log de erro, mesmo que outra seja a escolhida.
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
   * `authenticate` + `request.extend` + resposta de erro: o que o hook e o
   * middleware fazem. Rotas que passam recebem `Cache-Control: private` (se o
   * handler não definir outro): a resposta depende da credencial.
   */
  guard<User = AuthUser>(request: AsterRequest, response: AsterResponse, options: AuthRouteOptions<User> & { optional?: false }): Promise<AuthGuardRequiredResult<User>>
  guard<User = AuthUser>(request: AsterRequest, response: AsterResponse, options: AuthRouteOptions<User>): Promise<AuthGuardResult<User>>
  async guard<User = AuthUser>(request: AsterRequest, response: AsterResponse, options: AuthRouteOptions<User>): Promise<AuthGuardResult<User>> {
    try {
      const success = await this.authenticate(request, options)
      if (response.getHeader('Cache-Control') === undefined) response.setHeader('Cache-Control', 'private')
      if (!success) return {}
      const { user, ...auth } = success
      request.extend({ user, auth })
      return { success }
    } catch (error) {
      const authError = AuthError.from(error)
      // Falhas de estratégia e de authorize() já foram logadas na origem; aqui só config/bugs do próprio guard.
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
      // Exceção é falha do servidor (banco fora, bug), não falta de permissão: 500 logado.
      this.logger.error('auth authorize() threw', error)
      throw new AuthError('authorize() threw', C.INTERNAL, { cause: error })
    }
    if (!allowed) throw new AuthError('Authorization denied', C.FORBIDDEN)
  }

  /** `user[key]` quando é um array de strings. */
  private static list(user: unknown, key: 'roles' | 'scopes'): readonly string[] {
    const value = typeof user === 'object' && user !== null ? (user as Record<string, unknown>)[key] : undefined
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
  }
}
