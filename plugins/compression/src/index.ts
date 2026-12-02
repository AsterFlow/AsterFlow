import { Plugin } from '@asterflow/plugin'
import * as pkg from '../package.json'
import './controllers/compressionExtension'
import { CompressionRuntime } from './controllers/CompressionRuntime'
import { Compressor } from './controllers/Compressor'
import './types/asterflow.d.ts'
import type { CompressionOptions } from './types/compression'

export * from './controllers/CompressibleType'
export * from './controllers/Compressor'
export type * from './types/compression'

/**
 * Negotiated compression (br/gzip/deflate/zstd) in `onSend`: applies to every
 * outgoing response (404, 422, 500, responses from other plugins). The hook uses
 * `{ order: 'last' }` so it runs after the `onSend` hooks that change the body/ETag,
 * whatever the `app.use()` order.
 */
export const compressionPlugin = Plugin
  .create({ name: 'compression', flatten: false })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  .config<CompressionOptions>({})
  .derive('compressor', (context) => new Compressor(context))
  .on('beforeInitialize', (args) => CompressionRuntime.register(args))
  .on('onSend', ({ request, response, router, context, logger }) => context.compressor.process(request, response, router, logger), { order: 'last' })

export default compressionPlugin
