/** Byte signature ("magic number") used by `sniffContentType()`. */
export interface Signature {
  /** Detected media type. */
  mimeType: string
  /** Bytes of the signature. */
  bytes: readonly number[]
  /** Byte offset where the signature starts. Default: 0. */
  offset?: number
}

/** Codings of one `Accept-Encoding` header, resolved against a server list. */
export interface Negotiated {
  /** Acceptable codings, best first. */
  readonly ranked: readonly string[]
  /** Whether the body may be sent without a coding. */
  readonly identity: boolean
}
