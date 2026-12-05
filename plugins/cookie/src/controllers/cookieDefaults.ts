import type { CookieConfig, CookieOptions } from '../types/cookie'

/** Default attributes: `Path=/; HttpOnly; SameSite=Lax`. */
export const DEFAULT_COOKIE_OPTIONS: Readonly<CookieOptions> = Object.freeze({ path: '/', httpOnly: true, sameSite: 'lax' })

/** Default config of the plugin (only `defaults`). */
export const DEFAULT_COOKIE_CONFIG: CookieConfig = { defaults: DEFAULT_COOKIE_OPTIONS }

/** Merges option layers left to right, ignoring `undefined` keys (`{ path: undefined }` keeps `Path=/`). */
export function merge(...layers: (Readonly<CookieOptions> | undefined)[]): CookieOptions {
  const merged: Record<string, unknown> = {}
  for (const layer of layers) for (const [key, value] of Object.entries(layer ?? {})) if (value !== undefined) merged[key] = value
  return merged as CookieOptions
}
