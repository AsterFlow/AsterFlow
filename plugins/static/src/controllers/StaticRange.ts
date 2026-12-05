import { parse } from 'range-parser'
import type { ByteRange, RangeResult } from '../types/range'

/** `Range` header (RFC 9110 §14) through `range-parser`: only a single `bytes=` range is served. */
export class StaticRange {
  /**
   * `none`: no Range, invalid syntax, another unit or several ranges
   * (the server may ignore Range and answer 200). `unsatisfiable`: 416.
   */
  static parse(header: string | undefined, size: number): RangeResult {
    if (header === undefined) return { type: 'none' }
    const { code, type, ranges } = parse(size, header)
    if (type !== 'bytes' || code & 1 || ranges.length > 1) return { type: 'none' }
    const [range] = ranges
    if (range) return { type: 'range', start: range.start, end: range.end }
    return code & 2 ? { type: 'unsatisfiable' } : { type: 'none' }
  }

  /** `Content-Range` of a 206 (`bytes s-e/len`) or of a 416 (`bytes *\/len`). */
  static contentRange(size: number, range?: ByteRange): string {
    return range ? `bytes ${range.start}-${range.end}/${size}` : `bytes */${size}`
  }
}
