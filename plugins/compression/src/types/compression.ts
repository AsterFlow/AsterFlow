import type { AsterResponse } from '@asterflow/response'

/** Content-codings suportadas (RFC 9110 §8.4.1, RFC 8878 §7.2). */
export type Encoding = 'br' | 'gzip' | 'deflate' | 'zstd'

export interface CompressionOptions {
  /** Ordem de preferência do servidor (desempate de q iguais). Padrão: `['br', 'gzip', 'deflate']`; `zstd` é opt-in. */
  encodings?: Encoding[]
  /** Tamanho mínimo em bytes (corpos de tamanho conhecido). Padrão: 1024. */
  threshold?: number
  /** Substitui `CompressibleType.test`. */
  filter?: (contentType: string | undefined, response: AsterResponse) => boolean
  /** Brotli: `quality` 0-11. Padrão: 4 (o 11 do zlib é lento demais para respostas dinâmicas). */
  brotli?: { quality?: number }
  /** gzip: `level` -1-9 (-1 = padrão do zlib, 6). Padrão: 6. */
  gzip?: { level?: number }
  /** deflate: `level` -1-9 (-1 = padrão do zlib, 6). Padrão: 6. */
  deflate?: { level?: number }
  /** zstd: `level`. Padrão: 3. */
  zstd?: { level?: number }
  /** Comprime corpos em streaming. Padrão: `true`. */
  compressStreams?: boolean
  /** Troca um ETag forte por fraco (`W/"..."`) ao comprimir. Padrão: `true`. */
  weakenEtag?: boolean
}

/** Sobrescritas por rota via `.compression({...})`. */
export type RouteCompressionOptions = Pick<CompressionOptions, 'threshold' | 'encodings' | 'brotli' | 'gzip' | 'deflate' | 'zstd'>
