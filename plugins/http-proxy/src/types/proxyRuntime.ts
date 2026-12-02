import type { PluginLogger, RequestHookInput } from '@asterflow/plugin'
import type { AnyAsterflow } from 'asterflow'
import type { HttpProxyConfig } from './proxy'

/**
 * The `beforeInitialize` args read by `ProxyRuntime.register`.
 * Structural so it does not depend on the plugin definition.
 */
export interface ProxySetupArgs {
  /** The app being initialized (its registered routes). */
  instance: AnyAsterflow
  /** HTTP proxy plugin context (config + decorations); keys the per-app router. */
  context: HttpProxyConfig
  /** Logger of the HTTP proxy plugin. */
  logger: PluginLogger
}

/** The `onRequest` args read by `ProxyRuntime.handle`. */
export type ProxyHookArgs = Pick<RequestHookInput, 'request' | 'response' | 'router' | 'match'> & {
  /** The app, to look up the route of a normalized path. */
  instance: Pick<AnyAsterflow, 'matchRoute'>
  /** HTTP proxy plugin context (config + decorations); keys the per-app router. */
  context: HttpProxyConfig
  /** Logger of the HTTP proxy plugin. */
  logger: PluginLogger
}
