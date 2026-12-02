import type { ByteRange, RangeResult } from '../types/range'

/** `Range` header (RFC 9110 §14): only a single `bytes=` range. */
export class StaticRange {
  /**
   * `none`: no Range, invalid syntax, another unit or several ranges
   * (the server may ignore Range and answer 200). `unsatisfiable`: 416.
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

  /** `Content-Range` of a 206 (`bytes s-e/len`) or of a 416 (`bytes *\/len`). */
  static contentRange(size: number, range?: ByteRange): string {
    return range ? `bytes ${range.start}-${range.end}/${size}` : `bytes */${size}`
  }
}
