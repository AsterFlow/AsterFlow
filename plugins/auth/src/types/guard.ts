import type { PluginLogger, RequestHookInput } from '@asterflow/plugin'
import type { AnyAsterRequest } from '@asterflow/request'
import type { AsterResponse } from '@asterflow/response'
import type { AuthPluginConfig, AuthRouteOptions, AuthSuccess } from './auth'

/** Minimal logger used by the guard (the plugin logger, the one given to the middleware, or `AuthGuard.defaultLogger`). */
export type AuthLogger = Pick<PluginLogger, 'debug' | 'error'>

/** Request accepted by `app.auth`: the one of a handler, a middleware or a hook, on any runtime. */
export type AuthRequest = Pick<AnyAsterRequest, keyof AnyAsterRequest>

/**
 * The `onRequest` args used by the guard. Structural (instead of
 * `PluginHookArgs<typeof authPlugin, 'onRequest'>`) so the published types do not
 * depend on the plugin definition or on `asterflow`.
 */
export type AuthHookArgs = Pick<RequestHookInput, 'request' | 'response' | 'router'> & {
  /** Plugin context (only the config part is read). */
  context: AuthPluginConfig
  /** Plugin logger. */
  logger: AuthLogger
}

/** Protected route, as `assertRoutes` receives it (only the name and the strategies matter). */
export interface AuthGuardRoute {
  /** Path of the route. */
  path: string
  /** Relevant `.auth()` options (only `strategies`). */
  options: Pick<AuthRouteOptions<never>, 'strategies'>
}

/** Result of `guard()`: a ready error response, or the success (absent on an optional route without a credential). */
export type AuthGuardResult<User> = { denied: AsterResponse } | { denied?: undefined, success?: AuthSuccess<User> }

/** Result of `guard()` on a non-optional route: without `denied`, the success is always present. */
export type AuthGuardRequiredResult<User> = { denied: AsterResponse } | { denied?: undefined, success: AuthSuccess<User> }
