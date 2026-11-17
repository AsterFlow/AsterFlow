import { Plugin } from '@asterflow/plugin'
import { AsterRequest } from '@asterflow/request'
import { AsterResponse, errorBody } from '@asterflow/response'
import * as pkg from '../package.json'
import './controllers/cookieExtension'
import { CookieError } from './controllers/CookieError'
import { CookieRequest } from './controllers/CookieRequest'
import { CookieResponse } from './controllers/CookieResponse'
import { CookieSigner } from './controllers/CookieSigner'
import { CookieState } from './controllers/CookieState'
import { CookieStore } from './controllers/CookieStore'
import { CookieValidation } from './controllers/CookieValidation'
import './types/asterflow.d.ts'
import { DEFAULT_COOKIE_CONFIG, type CookieConfig } from './types/cookie'

export * from './controllers/CookieError'
export * from './controllers/CookieParser'
export * from './controllers/CookieRequest'
export * from './controllers/CookieResponse'
export * from './controllers/CookieSerializer'
export * from './controllers/CookieSigner'
export * from './controllers/CookieState'
export * from './controllers/CookieValidation'
export * from './types/cookie'
export * from './types/inferRequest'

export const cookiePlugin = Plugin
  .create({ name: CookieState.PLUGIN_NAME })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  .config<CookieConfig>(DEFAULT_COOKIE_CONFIG)
  .mixin(CookieRequest, CookieResponse)
  .on('beforeInitialize', (app, context, logger) => {
    // Classes compiladas deste app (mixins já aplicados antes do `beforeInitialize`).
    // Segredos inválidos derrubam o `listen()`, não a primeira requisição.
    // `bind`: outro plugin (ex.: session) pode já ter resolvido o estado via `CookieState.for(app)`.
    const state = CookieStore.bind(context, app.classes.get(AsterRequest).prototype, app.classes.get(AsterResponse).prototype)
    if (state.signer?.hasWeakSecret) {
      logger.warn('Cookie secret is shorter than the recommended size', { 'Minimum Bytes': CookieSigner.MIN_SECRET_BYTES })
    }
    // Rota com cookies assinados num app sem `secrets` é erro de configuração: falha no `listen()`.
    const misconfigured = state.signer ? undefined : app.routes().find((entry) => (entry.route.extensions.cookies?.signed.length ?? 0) > 0)
    if (misconfigured) {
      throw new CookieError(`Route "${misconfigured.path}" declares signed cookies but the cookie plugin has no \`secrets\``, 'SECRET_MISSING')
    }
  })
  .on('onRequest', ({ request, response, router, logger }) => {
    // Sem rota casada ou sem `.cookies(...)`: nada a validar e o parsing continua lazy.
    const spec = router?.route.extensions.cookies
    if (!spec) return

    // `cookies` existe em toda requisição de um app com o plugin (mixin); só é copiado se houver assinados a trocar.
    let input: Record<string, unknown> = request.cookies!
    if (spec.signed.length > 0) {
      // Uma busca do signer por requisição: a guarda abaixo e cada `unsign` usam o mesmo.
      const signer = CookieState.of(request)?.signer
      // Defesa extra: rota registrada depois do `listen()` escapa da checagem do `beforeInitialize`.
      if (!signer) {
        logger.error('Route declares signed cookies but the cookie plugin has no `secrets`', undefined, { Signed: spec.signed.join(', ') })
        return response.internalServerError(errorBody(500, 'COOKIE_SECRET_MISSING', 'Cookie secrets are not configured'))
      }
      input = { ...input }
      for (const name of spec.signed) {
        if (input[name] === undefined) continue
        // Em cache por requisição: o handler lê `unsignCookie`/`isCookieRotated(name)` sem refazer o HMAC.
        const result = CookieStore.unsign(request, name, signer)
        if (result) {
          input[name] = result.value
        } else {
          // Assinatura inválida/expirada: o cookie some antes da validação (nunca logar o valor).
          delete input[name]
          logger.debug('Discarded cookie with invalid signature', { Cookie: name })
        }
      }
    }

    const parsed = spec.schema.safeParse(input)
    if (!parsed.success) {
      return response.validationError(errorBody(422, 'COOKIE_VALIDATION_FAILED', 'Invalid cookies', { issues: CookieValidation.issues(parsed.error) }))
    }
    // zod expõe `data`, tsh expõe `value`; só a visão tipada muda (getCookie/getSignedCookie leem o header cru).
    request.extend({ cookies: 'data' in parsed ? parsed.data : parsed.value })
  })

export default cookiePlugin
