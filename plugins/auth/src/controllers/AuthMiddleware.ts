import type { AsterRequest } from '@asterflow/request'
import type { Responders } from '@asterflow/response'
import { Middleware } from '@asterflow/router'
import { DEFAULT_AUTH_CONFIG, type AuthInfo, type AuthPluginConfig, type AuthRouteOptions, type AuthUser } from '../types/auth'
import { AuthGuard, type AuthLogger } from './AuthGuard'
import type { AuthStrategy } from './AuthStrategy'

/** Fonte das estratégias do middleware: um guard pronto (`app.auth`), uma lista de estratégias ou uma config. */
export type AuthMiddlewareSource = AuthGuard | readonly AuthStrategy<unknown>[] | Partial<AuthPluginConfig>

/** Contexto que o middleware entrega ao handler (`{ user, auth }`). */
export type AuthMiddlewareContext<User> = { user: User, auth: AuthInfo }

/**
 * Autenticação como `Middleware` (`new Method({ use: [new AuthMiddleware(...)] })`)
 * para rotas sem `.auth()`. Mesmo comportamento do guard: 401/403/400/503 e
 * `request.user`, além de `user`/`auth` no contexto do handler. A config é
 * validada na construção (estratégia duplicada, desconhecida ou ausente lança).
 * Sem `logger` (e sem `app.auth` como fonte), usa `AuthGuard.defaultLogger`.
 */
export class AuthMiddleware<User = AuthUser> extends Middleware<Responders, 'auth', AuthMiddlewareContext<User>> {
  readonly guard: AuthGuard

  constructor(source: AuthMiddlewareSource, options: AuthRouteOptions<User> & { optional?: false } = {}, logger?: AuthLogger) {
    const guard = AuthMiddleware.toGuard(source, logger)
    guard.assertRoutes([{ path: 'AuthMiddleware', options }])
    super({
      name: 'auth',
      async onRun({ request, response, next }) {
        const result = await guard.guard(request as AsterRequest, response, options)
        if (result.denied) return result.denied
        const { user, ...auth } = result.success
        return next({ user, auth })
      }
    })
    this.guard = guard
  }

  private static toGuard(source: AuthMiddlewareSource, logger?: AuthLogger): AuthGuard {
    if (source instanceof AuthGuard) return source
    const config = Array.isArray(source) ? { strategies: source } : source as Partial<AuthPluginConfig>
    return new AuthGuard({ ...DEFAULT_AUTH_CONFIG, ...config }, logger)
  }
}
