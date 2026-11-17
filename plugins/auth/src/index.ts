import { Plugin } from '@asterflow/plugin'
import * as pkg from '../package.json'
import './controllers/authExtension'
import { AuthGuard } from './controllers/AuthGuard'
import './types/asterflow.d.ts'
import { DEFAULT_AUTH_CONFIG, type AuthPluginConfig } from './types/auth'

export * from './controllers/ApiKeyStrategy'
export * from './controllers/AuthError'
export * from './controllers/AuthGuard'
export * from './controllers/AuthMiddleware'
export * from './controllers/AuthResult'
export * from './controllers/AuthSecret'
export * from './controllers/AuthStrategy'
export * from './controllers/AuthTokenSource'
export * from './controllers/BearerStrategy'
export * from './types/auth'
export * from './types/inferRequest'

export const authPlugin = Plugin
  .create({ name: 'auth' })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  .config<AuthPluginConfig>(DEFAULT_AUTH_CONFIG)
  // Mesmo objeto de contexto no `use()` e no `listen()`: `app.auth` é o guard do hook.
  .extends((_app, context, logger) => ({ auth: AuthGuard.for(context, logger) }))
  .on('beforeInitialize', (app, context, logger) => {
    // Estratégia desconhecida, duplicada ou ausente derruba o `listen()`, não a primeira requisição.
    const routes = app.routes()
      .filter((entry) => entry.route.extensions.auth !== undefined)
      .map((entry) => ({ path: entry.path, options: entry.route.extensions.auth! }))
    AuthGuard.for(context, logger).assertRoutes(routes)
  })
  .on('onRequest', (args) => AuthGuard.handle(args))

export default authPlugin
