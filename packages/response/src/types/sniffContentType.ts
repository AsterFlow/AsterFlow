/** Byte signature ("magic number") used by `sniffContentType()`. */
export interface Signature {
  /** Detected media type. */
  mimeType: string
  /** Bytes of the signature. */
  bytes: readonly number[]
  /** Byte offset where the signature starts. Default: 0. */
  offset?: number
}
