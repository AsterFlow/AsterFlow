export type RangeResult =
  | { type: 'none' }
  | { type: 'unsatisfiable' }
  | { type: 'range', start: number, end: number }

/** Cabeçalho `Range` (RFC 9110 §14): só um intervalo `bytes=`. */
export class StaticRange {
  /**
   * `none`: sem Range, sintaxe inválida, outra unidade ou vários intervalos
   * (o servidor pode ignorar Range e responder 200). `unsatisfiable`: 416.
   */
  static parse(header: string | undefined, size: number): RangeResult {
    const match = header === undefined ? null : /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$/i.exec(header)
    if (!match) return { type: 'none' }
    const [, first = '', last = ''] = match
    if (first === '' && last === '') return { type: 'none' }

    if (first === '') {
      const suffix = Number(last)
      if (suffix === 0 || size === 0) return { type: 'unsatisfiable' }
      return { type: 'range', start: Math.max(0, size - suffix), end: size - 1 }
    }

    const start = Number(first)
    const end = last === '' ? size - 1 : Math.min(Number(last), size - 1)
    if (last !== '' && Number(last) < start) return { type: 'none' }
    if (start >= size) return { type: 'unsatisfiable' }
    return { type: 'range', start, end }
  }

  /** `Content-Range` de um 206 (`bytes s-e/len`) ou de um 416 (`bytes *\/len`). */
  static contentRange(size: number, range?: { start: number, end: number }): string {
    return range ? `bytes ${range.start}-${range.end}/${size}` : `bytes */${size}`
  }
}
