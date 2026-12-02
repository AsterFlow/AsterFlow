import { Plugin } from '@asterflow/plugin'
import * as pkg from '../package.json'
import './controllers/csrfExtension'
import { CsrfRequest } from './controllers/CsrfRequest'
import { CsrfResponse } from './controllers/CsrfResponse'
import { CsrfRuntime } from './controllers/CsrfRuntime'
import './types/asterflow.d.ts'
import type {
  CsrfConfig,
  CsrfCookieOptions,
  CsrfDefaultKeys,
  CsrfDefaults,
  CsrfErrorCode,
  CsrfFailure,
  CsrfFailureCode,
  CsrfMode,
  CsrfOriginCheck,
  CsrfRotateOptions,
  CsrfRouteOptions,
  CsrfSessionStore
} from './types/csrf'
import { DEFAULT_CSRF_CONFIG } from './controllers/CsrfDefaults'

// Public API: the plugin, the config error and the types/codes. The rest is internal.
export { CsrfError } from './controllers/CsrfError'
export { CSRF_FAILURE_CODES } from './controllers/CsrfFailures'
export { DEFAULT_CSRF_CONFIG } from './controllers/CsrfDefaults'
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
  CsrfRotateOptions,
  CsrfRouteOptions,
  CsrfSessionStore
}

export const csrfPlugin = Plugin
  .create({ name: 'csrf', flatten: false })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  .config<CsrfConfig>(DEFAULT_CSRF_CONFIG)
  .mixin(CsrfRequest, CsrfResponse)
  .on('beforeInitialize', (args) => CsrfRuntime.register(args))
  .on('onRequest', (args) => CsrfRuntime.handle(args))

export default csrfPlugin
