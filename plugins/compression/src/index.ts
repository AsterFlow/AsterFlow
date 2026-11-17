import { Plugin } from '@asterflow/plugin'
import * as pkg from '../package.json'
import './controllers/compressionExtension'
import { Compressor } from './controllers/Compressor'
import './types/asterflow.d.ts'
import type { CompressionOptions } from './types/compression'

export * from './controllers/AcceptEncoding'
export * from './controllers/CompressibleType'
export * from './controllers/Compressor'
export type * from './types/compression'

/**
 * Compressão negociada (br/gzip/deflate/zstd) no `onSend`: vale para toda
 * resposta que sai (404, 422, 500, respostas de outros plugins). O hook usa
 * `{ order: 'last' }`: roda depois dos `onSend` que alteram o corpo/ETag, seja
 * qual for a ordem de `app.use()`.
 */
export const compressionPlugin = Plugin
  .create({ name: 'compression' })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  .config<CompressionOptions>({})
  .derive('compressor', (context) => new Compressor(context))
  .on('beforeInitialize', (_app, context, logger) => {
    if (context.encodings?.includes('zstd') && !Compressor.supports('zstd')) {
      logger.warn('zstd was requested but this runtime\'s node:zlib does not support it; it will not be offered')
    }
  })
  .on('onSend', ({ request, response, router, context, logger }) => context.compressor.apply(request, response, router, logger), { order: 'last' })

export default compressionPlugin
