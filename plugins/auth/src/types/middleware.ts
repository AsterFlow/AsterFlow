import type { AuthGuard } from '../controllers/AuthGuard'
import type { AuthStrategy } from '../controllers/AuthStrategy'
import type { AuthInfo, AuthPluginConfig } from './auth'

/** Source of the middleware strategies: a ready guard (`app.auth`), a list of strategies or a config. */
export type AuthMiddlewareSource = AuthGuard | readonly AuthStrategy<unknown>[] | Partial<AuthPluginConfig>

/** Context the middleware hands to the handler (`{ user, auth }`). */
export type AuthMiddlewareContext<User> = {
  /** Authenticated user. */
  user: User
  /** Strategy, roles and scopes. */
  auth: AuthInfo
}
