import type { PluginLogger, RequestHookInput } from '@asterflow/plugin'
import type { AnyAsterflow } from 'asterflow'
import type { CsrfConfig } from './csrf'

/**
 * The `beforeInitialize` args read by `CsrfRuntime.register`.
 * Structural so it does not depend on the plugin definition.
 */
export interface CsrfSetupArgs {
  /** The app being initialized (its compiled request/response classes). */
  instance: AnyAsterflow
  /** CSRF plugin context (config + decorations). */
  context: CsrfConfig
  /** Logger of the CSRF plugin. */
  logger: PluginLogger
}

/** The `onRequest` args read by `CsrfRuntime.handle`. */
export type CsrfHookArgs = Pick<RequestHookInput, 'request' | 'response' | 'router'> & {
  /** Logger of the CSRF plugin. */
  logger: PluginLogger
}
