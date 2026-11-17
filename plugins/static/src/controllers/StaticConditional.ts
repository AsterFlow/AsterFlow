import type { Stats } from 'node:fs'

/** `mtime` ausente = o servidor não envia Last-Modified (`lastModified: false`): as formas de data são ignoradas. */
export type Validators = { etag?: string, mtime?: Date }
type RequestHeaders = Record<string, string | undefined>

/** Validadores e requisições condicionais (RFC 9110 §8.8 e §13). */
export class StaticConditional {
  /**
   * ETag em hexadecimal; `suffix` diferencia variantes. Fraco:
   * `W/"<size>-<mtime>"`. Forte (`strong`): `"<size>-<mtime>-<inode>"`.
   */
  static etag(stat: Pick<Stats, 'size' | 'mtimeMs'> & Partial<Pick<Stats, 'ino'>>, suffix = '', strong = false): string {
    const base = `${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}`
    return strong ? `"${base}-${(stat.ino ?? 0).toString(16)}${suffix}"` : `W/"${base}${suffix}"`
  }

  /** Comparação forte (§8.8.3.2): as duas tags fortes e iguais. */
  static strongMatch(a: string, b: string): boolean {
    const left = a.trim()
    return !left.startsWith('W/') && !b.startsWith('W/') && left === b
  }

  /**
   * `true` quando uma pré-condição falha (412, §13.2.2): If-Match (comparação
   * forte, `*` casa com qualquer arquivo existente) ou, sem ele,
   * If-Unmodified-Since (data inválida é ignorada).
   */
  static preconditionFailed(headers: RequestHeaders, { etag, mtime }: Validators): boolean {
    const match = headers['if-match']
    if (match !== undefined) {
      if (match.trim() === '*') return false
      return etag === undefined || !match.split(',').some((tag) => StaticConditional.strongMatch(tag, etag))
    }
    const since = headers['if-unmodified-since']
    if (since === undefined || mtime === undefined) return false
    const sinceSeconds = StaticConditional.seconds(since)
    return sinceSeconds !== undefined && Math.floor(mtime.getTime() / 1000) > sinceSeconds
  }

  /** Remove o `W/` para a comparação fraca. */
  static opaque(tag: string): string {
    return tag.trim().replace(/^W\//, '')
  }

  /** Data HTTP válida em segundos, ou `undefined`. */
  static seconds(value: string): number | undefined {
    const time = Date.parse(value)
    return Number.isNaN(time) ? undefined : Math.floor(time / 1000)
  }

  /**
   * `true` quando a resposta pode ser 304. If-None-Match (comparação fraca,
   * `*` e listas) tem precedência; If-Modified-Since só vale sem ele, com
   * data válida e não futura.
   */
  static isFresh(headers: RequestHeaders, { etag, mtime }: Validators): boolean {
    const noneMatch = headers['if-none-match']
    if (noneMatch !== undefined) {
      if (noneMatch.trim() === '*') return true
      if (etag === undefined) return false
      const target = StaticConditional.opaque(etag)
      return noneMatch.split(',').some((tag) => StaticConditional.opaque(tag) === target)
    }

    const since = headers['if-modified-since']
    if (since === undefined || mtime === undefined) return false
    const sinceSeconds = StaticConditional.seconds(since)
    if (sinceSeconds === undefined || sinceSeconds * 1000 > Date.now()) return false
    return Math.floor(mtime.getTime() / 1000) <= sinceSeconds
  }

  /**
   * If-Range (§13.1.5): comparação forte, então um ETag fraco nunca casa (com
   * o padrão `etag: true`, só a forma de data funciona; use `etag: 'strong'`).
   * A forma de data exige igualdade exata com o Last-Modified e que ele seja
   * um validador forte (§8.8.2.2: modificado há pelo menos 1 s); sem
   * Last-Modified enviado (`mtime` ausente) ela nunca casa.
   */
  static ifRangeMatches(value: string | undefined, { etag, mtime }: Validators): boolean {
    if (value === undefined) return true
    const trimmed = value.trim()
    if (trimmed.startsWith('"') || trimmed.startsWith('W/')) return etag !== undefined && StaticConditional.strongMatch(trimmed, etag)
    if (mtime === undefined || Date.now() - mtime.getTime() < 1000) return false
    return StaticConditional.seconds(trimmed) === Math.floor(mtime.getTime() / 1000)
  }
}
