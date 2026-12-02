import type { PluginLogger, RequestHookInput } from '@asterflow/plugin'
import type { AnyAsterflow } from 'asterflow'
import type { MultipartConfig } from './multipart'

/**
 * The `onRequest` args read by `MultipartRuntime.handle`.
 * Structural so it does not depend on the plugin definition.
 */
export type MultipartHookArgs = Pick<RequestHookInput, 'request' | 'response' | 'router'> & {
  /** The app that owns the request (its effective `MultipartParser` class). */
  instance: AnyAsterflow
  /** Multipart plugin context (config + decorations). */
  context: MultipartConfig
  /** Logger of the multipart plugin. */
  logger: PluginLogger
}

/** The `onFinal` args read by `MultipartRuntime.cleanup`. */
export type MultipartCleanupArgs = Pick<RequestHookInput, 'request'>
