import type { JWTPluginConfig } from '../types/jwt'

/** Default configuration of the jwt plugin. */
export const DEFAULT_JWT_CONFIG: JWTPluginConfig = {
  cookie: false,
  realm: 'api'
}
