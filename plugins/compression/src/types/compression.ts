import type { AsterResponse } from '@asterflow/response'

/** Supported content-codings (RFC 9110 §8.4.1, RFC 8878 §7.2). */
export type Encoding = 'br' | 'gzip' | 'deflate' | 'zstd'

/** Global options of the compression plugin. */
export interface CompressionOptions {
  /** Server preference order (tie-break for equal q). Default: `['br', 'gzip', 'deflate']`; `zstd` is opt-in. */
  encodings?: Encoding[]
  /** Minimum size in bytes (bodies of known size). Default: 1024. */
  threshold?: number
  /**
   * Buffered bodies smaller than this many bytes are compressed synchronously on the event loop
   * (`zlib.*Sync`) instead of queueing on the libuv threadpool (4 threads by default), whose
   * hand-off costs more than compressing a few KiB. Set `0` to always use the threadpool.
   * Default: 16384.
   */
  syncThreshold?: number
  /** Replaces `Compressor.compressible` (mime-db through `compressible`). */
  filter?: (contentType: string | undefined, response: AsterResponse) => boolean
  /** Brotli: `quality` 0-11. Default: 4 (zlib's 11 is too slow for dynamic responses). */
  brotli?: { quality?: number }
  /** gzip: `level` -1-9 (-1 = zlib default, 6). Default: 6. */
  gzip?: { level?: number }
  /** deflate: `level` -1-9 (-1 = zlib default, 6). Default: 6. */
  deflate?: { level?: number }
  /** zstd: `level`. Default: 3. */
  zstd?: { level?: number }
  /** Compresses streaming bodies. Default: `true`. */
  compressStreams?: boolean
  /** Replaces a strong ETag with a weak one (`W/"..."`) when compressing. Default: `true`. */
  weakenEtag?: boolean
}

/** Per-route overrides through `.compression({...})`. */
export type RouteCompressionOptions = Pick<CompressionOptions, 'threshold' | 'encodings' | 'brotli' | 'gzip' | 'deflate' | 'zstd'>
