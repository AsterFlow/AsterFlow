import { Plugin } from '@asterflow/plugin'
import * as pkg from '../package.json'
import { DEFAULT_COOKIE_CONFIG } from './controllers/cookieDefaults'
import './controllers/cookieExtension'
import { CookieRequest } from './controllers/CookieRequest'
import { CookieResponse } from './controllers/CookieResponse'
import { CookieRuntime } from './controllers/CookieRuntime'
import { CookieState } from './controllers/CookieState'
import './types/asterflow.d.ts'
import type { CookieConfig } from './types/cookie'

export { DEFAULT_COOKIE_OPTIONS } from './controllers/cookieDefaults'
export { CookieError } from './controllers/CookieError'
export { CookieParser } from './controllers/CookieParser'
export { CookieSerializer } from './controllers/CookieSerializer'
export { CookieSigner } from './controllers/CookieSigner'
export { CookieState } from './controllers/CookieState'
export type {
  CookieConfig,
  CookieErrorCode,
  CookieIssue,
  CookieOptions,
  CookiePriority,
  CookieSameSite,
  CookieScope,
  CookieSignerOptions,
  CookieSignOptions,
  UnsignResult
} from './types/cookie'
export type { InferCookieRequestFragment } from './types/cookieExtension'
export type { CookieStateHost, ResolvedCookieState } from './types/cookieState'

export const cookiePlugin = Plugin
  .create({ name: CookieState.PLUGIN_NAME, flatten: false })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  .config<CookieConfig>(DEFAULT_COOKIE_CONFIG)
  .mixin(CookieRequest, CookieResponse)
  .on('beforeInitialize', (args) => CookieRuntime.register(args))
  .on('onRequest', (args) => CookieRuntime.handle(args))

export default cookiePlugin
