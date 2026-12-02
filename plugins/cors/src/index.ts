import { Plugin } from '@asterflow/plugin'
import * as pkg from '../package.json'
import './controllers/corsExtension'
import { CorsPolicy } from './controllers/CorsPolicy'
import { CorsRuntime } from './controllers/CorsRuntime'
import './types/corsExtension.d.ts'
import type { CorsOptions } from './types/cors'

export * from './controllers/CorsPolicy'
export * from './types/cors'

/**
 * CORS per the Fetch Standard. Register it **before** plugins that reject
 * requests (auth, rate-limit): the preflight carries no credentials.
 * Headers are written in a `{ final: true }` `onSend`, so they apply to every
 * outgoing response (including 404/422/500 and other plugins' short-circuits).
 */
export const corsPlugin = Plugin
  .create({ name: 'cors', flatten: false })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  .config<CorsOptions>(CorsPolicy.DEFAULTS)
  /* Validates the options (fails `listen()`, not the first request) and logs the warnings. */
  .on('beforeInitialize', ({ instance, context, logger }) => CorsRuntime.register(instance, context, logger))
  .on('onRequest', (args) => CorsRuntime.handle(args))
  .on('onSend', (args) => CorsRuntime.finalize(args), { final: true })

export default corsPlugin
