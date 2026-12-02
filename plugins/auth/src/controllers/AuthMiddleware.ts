import type { Responders } from '@asterflow/response'
import { Middleware } from '@asterflow/router'
import { DEFAULT_AUTH_CONFIG } from './authConfig'
import type { AuthPluginConfig, AuthRouteOptions, AuthUser } from '../types/auth'
import { AuthGuard } from './AuthGuard'
import type { AuthLogger } from '../types/guard'
import type { AuthMiddlewareContext, AuthMiddlewareSource } from '../types/middleware'

/**
 * Authentication as a `Middleware` (`new Method().use(new AuthMiddleware(...))`)
 * for routes without `.auth()`. Same behavior as the guard: 401/403/400/503 and
 * `request.user`, plus `user`/`auth` in the handler context. The config is
 * validated at construction (a duplicated, unknown or missing strategy throws).
 * Without `logger` (and without `app.auth` as the source), it uses `AuthGuard.defaultLogger`.
 */
export class AuthMiddleware<User = AuthUser> extends Middleware<Responders, 'auth', AuthMiddlewareContext<User>> {
  readonly guard: AuthGuard

  constructor(source: AuthMiddlewareSource, options: AuthRouteOptions<User> & { optional?: false } = {}, logger?: AuthLogger) {
    const guard = AuthMiddleware.toGuard(source, logger)
    guard.assertRoutes([{ path: 'AuthMiddleware', options }])
    super({
      name: 'auth',
      async onRun({ request, response, next }) {
        const result = await guard.guard(request, response, options)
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
