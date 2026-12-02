import type { CompressionSetupArgs } from '../types/compressionRuntime'
import { Compressor } from './Compressor'

/** Glue between the compression plugin and the core (internal, not exported by the package). */
export class CompressionRuntime {
  /** Warns at boot when `zstd` was requested but the runtime's `node:zlib` lacks it (it is then not offered). */
  static register({ context, logger }: CompressionSetupArgs): void {
    if (context.encodings?.includes('zstd') && !Compressor.supports('zstd')) {
      logger.warn('zstd was requested but this runtime\'s node:zlib does not support it; it will not be offered')
    }
  }
}
