import type { AuthPluginConfig } from '../types/auth'

/** Default configuration of the authentication plugin. */
export const DEFAULT_AUTH_CONFIG: AuthPluginConfig & { retryAfter: number } = {
  realm: 'asterflow',
  strategies: [],
  retryAfter: 30
}
