import { Plugin } from '@asterflow/plugin'
import './controllers/helmetExtension'
import { HelmetResponse } from './controllers/HelmetResponse'
import { HelmetRuntime } from './controllers/HelmetRuntime'
import './types/asterflow.d.ts'
import type { HelmetOptions } from './types/helmet'

export * from './controllers/ContentSecurityPolicy'
export * from './controllers/HelmetHeaders'
export * from './controllers/HelmetPolicy'
export * from './types/helmet'

/**
 * Helmet-style security headers on every response (404/422/500 and
 * short-circuits included), precomputed once per app and per route.
 * Defaults equal to helmet v8; each header can be configured or
 * turned off, and `.helmet()` overrides per route.
 * `HelmetResponse`/`HelmetRuntime` are internal (not exported).
 */
export const helmetPlugin = Plugin
  .create({ name: 'helmet', flatten: false })
  // Single source of the decorations: `HelmetRuntime` separates them from the options in `register`.
  .decorate('creator', HelmetRuntime.DECORATIONS.creator)
  .decorate('version', HelmetRuntime.DECORATIONS.version)
  /** `{}`: the `build()` merge is shallow, so the defaults are resolved by `HelmetPolicy`. */
  .config<HelmetOptions>({})
  .mixin(HelmetResponse)
  /** Validates the options (failing `listen()`, not the first request) and logs the warnings. */
  .on('beforeInitialize', ({ instance, context, logger }) => HelmetRuntime.register(instance, context, logger))
  .on('onRequest', (args) => HelmetRuntime.handle(args))

export default helmetPlugin
