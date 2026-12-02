import { CookieSigner, CookieState } from '@asterflow/cookie'
import { Plugin } from '@asterflow/plugin'
import { AsterRequest } from '@asterflow/request'
import * as pkg from '../package.json'
import { SessionManager } from './controllers/SessionManager'
import { SessionRequest } from './controllers/SessionRequest'
import './types/asterflow.d.ts'
import { DEFAULT_SESSION_CONFIG } from './defaults'
// Imported locally so the `.d.ts` emission references the names directly.
import type { RegenerateOptions, SessionConfig, SessionCookieOptions, SessionData, SessionErrorCode, SessionInit, SessionRecord, SessionSetOptions, SessionStore } from './types/session'

export { MemoryStore } from './controllers/MemoryStore'
export { Session } from './controllers/Session'
export { SessionError } from './controllers/SessionError'
export { SessionIdGenerator } from './controllers/SessionIdGenerator'
export { SessionStoreCheck } from './controllers/SessionStoreCheck'
export { DEFAULT_SESSION_CONFIG } from './defaults'
export type { RegenerateOptions, SessionConfig, SessionCookieOptions, SessionData, SessionErrorCode, SessionInit, SessionRecord, SessionSetOptions, SessionStore }
export type { MemoryStoreOptions } from './types/memoryStore'

export const sessionPlugin = Plugin
  .create({ name: 'session', flatten: false })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  /**
   * `secrets` is optional in the type: with `cookiePlugin` registered (with `secrets`) the session reuses its signer.
   * Another plugin's presence cannot be typed here, so the check happens in `listen()` (SECRET_MISSING).
   */
  .config<SessionConfig>(DEFAULT_SESSION_CONFIG)
  .mixin(SessionRequest)
  /**
   * An invalid config fails `listen()`, not the first request. Reads the `cookiePlugin` state
   * (when registered, in any order) for shared secrets and defaults.
   */
  .on('beforeInitialize', ({ instance, context, logger }) => {
    const state = SessionManager.resolve(context, CookieState.for(instance))
    if (state.signer.hasWeakSecret) {
      logger.warn('allowWeakSecrets accepted a short session secret: never use it in production', { 'Minimum Bytes': CookieSigner.MIN_SECRET_BYTES })
    }
    if (!context.store) {
      logger.warn('Using the in-memory session store: not shared between processes; use a persistent store in production')
    }
    if (state.cookie.secure !== true) {
      /** RFC 6265 §4.1.2.5 / OWASP: without Secure the ID travels over plain HTTP. */
      logger.warn('Session cookie is not Secure: set cookie.secure = true (and prefer the __Host- prefix) in production')
    }
    SessionManager.install(state, instance, instance.classes.get(AsterRequest).prototype)
  })
  /** `final`: runs after the other `onSend` hooks, on the response that actually leaves (including the fallback 500). */
  .on('onSend', ({ request, response }) => SessionManager.finalize(request, response), { final: true })
  .on('onClose', async ({ instance }) => {
    await SessionManager.close(instance)
  })

export default sessionPlugin
