import { Plugin } from '@asterflow/plugin'
import * as pkg from '../package.json'
import './controllers/jwtExtension'
import { JWT } from './controllers/JWT'
import { JWTError } from './controllers/JWTError'
import { JWTGuard } from './controllers/JWTGuard'
import './types/asterflow.d.ts'
import { DEFAULT_JWT_CONFIG, JWTErrorCodes, type JWTPluginConfig } from './types/jwt'

export * from './controllers/AuthChallenge'
export * from './controllers/Base64Url'
export * from './controllers/BearerToken'
export * from './controllers/JWKSet'
export * from './controllers/JWT'
export * from './controllers/JWTAlgorithm'
export * from './controllers/JWTClaims'
export * from './controllers/JWTDuration'
export * from './controllers/JWTError'
export * from './controllers/JWTGuard'
export * from './controllers/JWTHeader'
export * from './controllers/JWTKey'
export * from './controllers/JWTScope'
export * from './types/inferRequest'
export * from './types/jwt'

export const jwtPlugin = Plugin
  .create({ name: 'jwt' })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  .config<JWTPluginConfig>(DEFAULT_JWT_CONFIG)
  // Mesmo objeto de contexto no `use()` e no `listen()`: `app.jwt` e `plugins.jwt` são a mesma instância.
  .extends((_app, context) => ({ jwt: JWT.for(context) }))
  // Importa as chaves no `listen()`: PEM inválido ou segredo curto derruba o boot, não a primeira requisição.
  .derive('jwt', (context) => JWT.for(context).ready())
  .on('beforeInitialize', async (app, context) => {
    const guarded = app.routes().filter((entry) => entry.route.extensions.jwt !== undefined)
    // Igual a um PEM inválido: falha no boot, não com 401 em toda requisição.
    if (guarded.length > 0 && !await context.jwt.canVerify()) {
      throw new JWTError(
        `Routes use .jwt() but the jwt plugin has no verification key (${guarded.map((entry) => entry.path).join(', ')}); configure secret, publicKey, privateKey, keys or jwks`,
        JWTErrorCodes.KEY_INVALID
      )
    }
  })
  .on('onRequest', (args) => JWTGuard.handle(args))

export default jwtPlugin
