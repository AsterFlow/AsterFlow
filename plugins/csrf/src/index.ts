import { Plugin } from '@asterflow/plugin'
import { AsterRequest } from '@asterflow/request'
import { AsterResponse } from '@asterflow/response'
import * as pkg from '../package.json'
import './controllers/csrfExtension'
import { CsrfGuard } from './controllers/CsrfGuard'
import { CsrfRequest } from './controllers/CsrfRequest'
import { CsrfResponse } from './controllers/CsrfResponse'
import { CsrfSettings } from './controllers/CsrfSettings'
import { CsrfStore } from './controllers/CsrfStore'
import './types/asterflow.d.ts'
import { DEFAULT_CSRF_CONFIG, type CsrfConfig } from './types/csrf'

// API pública: o plugin, o erro de config e os tipos/códigos. O resto é interno.
export { CsrfError } from './controllers/CsrfError'
export { CSRF_FAILURE_CODES, DEFAULT_CSRF_CONFIG } from './types/csrf'
export type {
  CsrfConfig,
  CsrfCookieOptions,
  CsrfDefaultKeys,
  CsrfDefaults,
  CsrfErrorCode,
  CsrfFailure,
  CsrfFailureCode,
  CsrfMode,
  CsrfOriginCheck,
  CsrfRequestInstance,
  CsrfRouteOptions,
  CsrfSessionStore
} from './types/csrf'

export const csrfPlugin = Plugin
  .create({ name: 'csrf' })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  .config<CsrfConfig>(DEFAULT_CSRF_CONFIG)
  .mixin(CsrfRequest, CsrfResponse)
  .on('beforeInitialize', (app, context, logger) => {
    // Config inválida (sem `secrets`, nome de cookie inválido...) derruba o `listen()`.
    const settings = CsrfSettings.resolve(context)
    for (const warning of settings.warnings) logger.warn(warning)
    CsrfStore.install(settings, logger, app.classes.get(AsterRequest).prototype, app.classes.get(AsterResponse).prototype)
  })
  .on('onRequest', async ({ request, response, router, logger }) => {
    const settings = CsrfStore.state(request)
    if (!settings) return
    // `csrfToken()` precisa da resposta para agendar o `Set-Cookie`.
    request.locals.csrfResponse = response

    // Sem rota casada: o 404 do core segue intacto.
    const options = router?.route.extensions.csrf
    if (!router || options === false || settings.ignoredMethods.has(request.getMethod())) return

    const failure = await CsrfGuard.verify(request, settings, CsrfSettings.route(settings, options))
    if (!failure) return
    // Nunca logar valores de token.
    if (failure.status === 500) logger.error('CSRF synchronizer mode has no session on the request', undefined, { Path: request.getPathname() })
    else logger.debug('CSRF check failed', { Code: failure.code, Method: request.getMethod(), Path: request.getPathname() })
    return CsrfGuard.reject(response, failure)
  })

export default csrfPlugin
