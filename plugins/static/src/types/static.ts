import type { Stats } from 'node:fs'
import type { AsterResponse } from '@asterflow/response'

export type DotfilesPolicy = 'ignore' | 'deny' | 'allow'
export type PrecompressedEncoding = 'br' | 'gzip'

export interface StaticConfig {
  /** Diretório servido (resolvido com `path.resolve`). Obrigatório. */
  root: string
  /** Prefixo da URL; padrão `/`. */
  prefix?: string
  /** Arquivos de índice para diretórios; `false` desliga. Padrão `['index.html']`. */
  index?: string[] | false
  /** Extensões tentadas quando o caminho não tem extensão (ex.: `['html']`). */
  extensions?: string[] | false
  /** `ignore` (miss), `deny` (403) ou `allow`. Padrão `ignore`. */
  dotfiles?: DotfilesPolicy
  /** Segue symlinks que saem do root. Padrão `false`. */
  followSymlinks?: boolean
  /**
   * `true`/`'weak'`: ETag fraco (tamanho + mtime). `'strong'`: ETag forte
   * (tamanho + mtime + inode), necessário para `If-Range`/`If-Match` com
   * entity-tag. `false` desliga. Padrão `true`.
   */
  etag?: boolean | 'weak' | 'strong'
  /** Cabeçalho `Last-Modified`. Padrão `true`. */
  lastModified?: boolean
  /** `max-age` em segundos (finito e `>= 0`). Padrão `0`. */
  maxAge?: number
  /** Adiciona `immutable` quando `maxAge > 0`. */
  immutable?: boolean
  /** `false` não define `Cache-Control`. Padrão `true`. */
  cacheControl?: boolean
  /** Suporte a `Range` (`Accept-Ranges: bytes`). Padrão `true`. */
  acceptRanges?: boolean
  /** Variantes `.br`/`.gz` pré-comprimidas; `true` = `['br', 'gzip']`. */
  precompressed?: boolean | PrecompressedEncoding[]
  /** Um miss segue para as rotas/404 (padrão). `false`: o plugin responde 404/405. */
  fallthrough?: boolean
  /** Arquivo servido (200) para navegações HTML sem arquivo, ex.: `'index.html'`. */
  spa?: string | false
  /** `Cache-Control` do fallback SPA (nunca `immutable`). Padrão `'no-cache'`. */
  spaCacheControl?: string
  /** Chamado antes de enviar cada arquivo. */
  setHeaders?: (response: AsterResponse, filePath: string, stat: Stats) => void
  /** Mapa extra `extensão -> Content-Type`. */
  mimeTypes?: Record<string, string>
}

export const DEFAULT_CONFIG: Omit<StaticConfig, 'root'> = {
  prefix: '/',
  index: ['index.html'],
  extensions: false,
  dotfiles: 'ignore',
  followSymlinks: false,
  etag: true,
  lastModified: true,
  maxAge: 0,
  immutable: false,
  cacheControl: true,
  acceptRanges: true,
  precompressed: false,
  fallthrough: true,
  spa: false,
  spaCacheControl: 'no-cache'
}

export type StaticErrorCode = 'ROOT_REQUIRED' | 'INVALID_MAX_AGE'

export class StaticError extends Error {
  constructor(message: string, readonly code: StaticErrorCode) {
    super(message)
    this.name = 'StaticError'
  }
}
