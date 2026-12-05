import { Plugin } from '@asterflow/plugin'
import * as pkg from '../package.json'
import './controllers/authExtension'
import { AuthGuard } from './controllers/AuthGuard'
import './types/asterflow.d.ts'
import { DEFAULT_AUTH_CONFIG } from './controllers/AuthError'
import type { AuthPluginConfig } from './types/auth'
import * as AuthResult from './controllers/AuthResult'
import * as AuthTokenSource from './controllers/AuthTokenSource'

export { ApiKeyStrategy } from './controllers/ApiKeyStrategy'
export { AuthResult, AuthTokenSource }
export * from './controllers/AuthError'
export * from './controllers/AuthGuard'
export * from './controllers/AuthMiddleware'
export * from './controllers/AuthStrategy'
export * from './controllers/BearerStrategy'
export * from './types/auth'
export * from './types/inferRequest'
export type * from './types/error'
export type * from './types/guard'
export type * from './types/middleware'
export type * from './types/result'
export type * from './types/strategy'
export type * from './types/tokenSource'

export const authPlugin = Plugin
  .create({ name: 'auth', flatten: false })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  .config<AuthPluginConfig>(DEFAULT_AUTH_CONFIG)
  /* The same context object is used by `use()` and `listen()`: `app.auth` is the hook's guard. */
  .extends(({ context, logger }) => ({ auth: AuthGuard.for(context, logger) }))
  .on('beforeInitialize', async ({ instance, context, logger }) => {
    /* An unknown, duplicated or missing strategy fails `listen()`, not the first request. */
    const routes = instance.routes.list().flatMap((entry) => {
      const options = entry.definition.extensions.auth
      return options ? [{ path: entry.path, options }] : []
    })
    const guard = AuthGuard.for(context, logger)
    guard.assertRoutes(routes)
    await guard.ready()
  })
  .on('onRequest', (args) => AuthGuard.handle(args))

export default authPlugin
