import { CookieSigner, CookieState } from '@asterflow/cookie'
import { Plugin } from '@asterflow/plugin'
import { AsterRequest } from '@asterflow/request'
import * as pkg from '../package.json'
import { SessionManager } from './controllers/SessionManager'
import { SessionRequest } from './controllers/SessionRequest'
import './types/asterflow.d.ts'
import { DEFAULT_SESSION_CONFIG, type SessionConfig } from './types/session'

export * from './controllers/MemoryStore'
export * from './controllers/Session'
export * from './controllers/SessionError'
export * from './controllers/SessionIdGenerator'
export * from './controllers/SessionManager'
export * from './controllers/SessionRequest'
export * from './types/session'

export const sessionPlugin = Plugin
  .create({ name: 'session' })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  // `secrets` é opcional no tipo: com o `cookiePlugin` registrado (com `secrets`) a sessão reusa o signer dele.
  // A presença de outro plugin não é tipável aqui, então a checagem é no `listen()` (SECRET_MISSING).
  .config<SessionConfig>(DEFAULT_SESSION_CONFIG)
  .mixin(SessionRequest)
  .on('beforeInitialize', (app, context, logger) => {
    // Config inválida derruba o `listen()`, não a primeira requisição.
    // Estado do `cookiePlugin` (se registrado, em qualquer ordem): segredos e defaults compartilhados.
    const state = SessionManager.resolve(context, CookieState.for(app))
    if (state.signer.hasWeakSecret) {
      logger.warn('Session secret is shorter than the recommended size', { 'Minimum Bytes': CookieSigner.MIN_SECRET_BYTES })
    }
    if (!context.store) {
      logger.warn('Using the in-memory session store: not shared between processes; use a persistent store in production')
    }
    if (state.cookie.secure !== true) {
      // RFC 6265 §4.1.2.5 / OWASP: sem Secure o ID trafega em HTTP puro.
      logger.warn('Session cookie is not Secure: set cookie.secure = true (and prefer the __Host- prefix) in production')
    }
    SessionManager.install(state, app, app.classes.get(AsterRequest).prototype)
  })
  // `final`: roda depois dos outros `onSend`, sobre a resposta que realmente sai (inclusive o 500 de fallback).
  .on('onSend', async ({ request, response }) => {
    await SessionManager.finalize(request, response)
  }, { final: true })
  .on('onClose', async (app) => {
    await SessionManager.close(app)
  })

export default sessionPlugin
