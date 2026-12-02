import type { PluginLogger } from '@asterflow/plugin'
import type { CompressionOptions } from './compression'

/**
 * The `beforeInitialize` args read by `CompressionRuntime.register`.
 * Structural so it does not depend on the plugin definition.
 */
export interface CompressionSetupArgs {
  /** Compression plugin context (config + decorations). */
  context: CompressionOptions
  /** Logger of the compression plugin. */
  logger: PluginLogger
}
