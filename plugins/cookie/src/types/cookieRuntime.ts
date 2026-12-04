import type { PluginLogger, RequestHookInput } from '@asterflow/plugin'
import type { AnyAsterflow } from 'asterflow'
import type { CookieConfig } from './cookie'

/**
 * The `beforeInitialize` args read by `CookieRuntime.register`.
 * Structural so it does not depend on the plugin definition.
 */
export interface CookieSetupArgs {
  /** The app being initialized (its compiled classes and its routes). */
  instance: AnyAsterflow
  /** Cookie plugin context (config + decorations). */
  context: CookieConfig
  /** Logger of the cookie plugin. */
  logger: PluginLogger
}

/** The `onRequest` args read by `CookieRuntime.handle`. */
export type CookieHookArgs = Pick<RequestHookInput, 'request' | 'response' | 'router'> & {
  /** Logger of the cookie plugin. */
  logger: PluginLogger
}
