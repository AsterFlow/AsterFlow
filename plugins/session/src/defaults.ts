import type { ResolvedDefaults, SessionCookieOptions } from './types/session'

/** Default attributes of the session cookie. */
export const DEFAULT_SESSION_COOKIE: Readonly<SessionCookieOptions> = Object.freeze({ path: '/', httpOnly: true, sameSite: 'lax' })

/** Default values of `SessionConfig`. */
export const DEFAULT_SESSION_CONFIG = Object.freeze({
  cookieName: 'sid',
  idleTimeout: 1800,
  absoluteTimeout: 86_400,
  rolling: false,
  saveUninitialized: false,
  saveOnError: false
} satisfies ResolvedDefaults)
