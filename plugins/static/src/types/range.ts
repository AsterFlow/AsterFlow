/** Inclusive byte range. */
export type ByteRange = { start: number, end: number }

/** Result of parsing the `Range` header. */
export type RangeResult =
  | { type: 'none' }
  | { type: 'unsatisfiable' }
  | ({ type: 'range' } & ByteRange)
