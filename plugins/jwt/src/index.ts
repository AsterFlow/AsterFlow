import { Plugin } from '@asterflow/plugin'
import * as pkg from '../package.json'
import './controllers/jwtExtension'
import { JWT } from './controllers/JWT'
import { JWTGuard } from './controllers/JWTGuard'
import './types/asterflow.d.ts'
import { DEFAULT_JWT_CONFIG } from './controllers/JWTConfig'
import type { JWTPluginConfig, JWTPluginProps } from './types/jwt'

export { AuthChallenge } from './controllers/AuthChallenge'
export { BearerToken } from './controllers/BearerToken'
export { JWKSet, LocalJWKSet, RemoteJWKSet } from './controllers/JWKSet'
export { JWT } from './controllers/JWT'
export { JWTError } from './controllers/JWTError'
export { JWTErrorCodes } from './controllers/JWTErrorCodes'
export { JWTKey } from './controllers/JWTKey'
export { JWTScope } from './controllers/JWTScope'
export type { BearerChallenge, BearerCredential } from './types/bearer'
export type { JWTErrorCode, JWTErrorResponseOptions, JWTPublicError } from './types/error'
export type { InferJWTRequestFragment } from './types/inferRequest'
export type { RemoteJWKSetOptions } from './types/jwks'
export type * from './types/jwt'
export type { JWTKeyOptions } from './types/key'
export type { JWTVerifyResult } from './types/verify'
export type { JsonWebKey } from './types/webcrypto'

export const jwtPlugin: Plugin<JWTPluginProps> = Plugin
  .create({ name: 'jwt', flatten: false })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  .config<JWTPluginConfig>(DEFAULT_JWT_CONFIG)
  // Same context object in `use()` and in `listen()`: `app.jwt` and `app.plugin(jwtPlugin).jwt` are the same instance.
  .extends(({ context }) => ({ jwt: JWT.for(context) }))
  // Imports the keys on `listen()`: an invalid PEM or a short secret brings the boot down, not the first request.
  .derive('jwt', (context) => JWT.for(context).ready())
  .on('beforeInitialize', (args) => JWTGuard.register(args))
  .on('onRequest', (args) => JWTGuard.handle(args))

export default jwtPlugin
