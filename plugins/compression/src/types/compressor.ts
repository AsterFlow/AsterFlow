import type { PluginLogger } from '@asterflow/plugin'
import type zlib from 'node:zlib'
import type { CompressionOptions, Encoding } from './compression'

/** Global options with the defaults already applied. */
export type Options = CompressionOptions & Required<Pick<CompressionOptions, 'encodings' | 'threshold' | 'syncThreshold' | 'compressStreams' | 'weakenEtag'>>
/** Resolved options, including the encodings available in the runtime. */
export type ResolvedOptions = Options & { available: readonly Encoding[] }
/** Parameters accepted by the zlib compressors. */
export type ZlibParams = zlib.ZlibOptions | zlib.BrotliOptions | zlib.ZstdOptions
/** Function that compresses a whole buffer asynchronously. */
export type BufferCompressor = (input: Uint8Array, options: ZlibParams) => Promise<Buffer>
/** Function that compresses a whole buffer synchronously. */
export type SyncBufferCompressor = (input: Uint8Array, options: ZlibParams) => Buffer
/** Decisions of `Compressor.process()` that the encoding step needs. */
export interface EncodeContext {
  /** Final `Content-Type` of the response, if any. */
  readonly contentType: string | undefined
  /** `HEAD` request: only the headers change. */
  readonly isHead: boolean
  /** Effective options of the route. */
  readonly options: ResolvedOptions
  readonly logger: PluginLogger | undefined
}
