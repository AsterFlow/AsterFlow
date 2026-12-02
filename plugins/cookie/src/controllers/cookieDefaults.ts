import type { CookieConfig, CookieOptions } from '../types/cookie'

/** Default attributes: `Path=/; HttpOnly; SameSite=Lax`. */
export const DEFAULT_COOKIE_OPTIONS: Readonly<CookieOptions> = Object.freeze({ path: '/', httpOnly: true, sameSite: 'lax' })

/** Default config of the plugin (only `defaults`). */
export const DEFAULT_COOKIE_CONFIG: CookieConfig = { defaults: DEFAULT_COOKIE_OPTIONS }
