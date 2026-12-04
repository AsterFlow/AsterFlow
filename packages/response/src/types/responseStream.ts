import type { ResponseStreamError } from '../controllers/ResponseStream'

/** Node `Readable` seen structurally (without importing `stream` at runtime). */
export interface DestroyableStream {
  /** Ends the stream, optionally with an error. */
  destroy(error?: Error): unknown
}

/** Result of one read of a source, before its chunk is checked. */
export interface ChunkResult {
  /** `true` at the end of the source. */
  done?: boolean
  /** The chunk: the types promise text or bytes, a source may still give anything. */
  value?: unknown
}

/** Who waits for the response: its `signal` aborts when the client leaves (an `AsterRequest`). */
export interface ResponseClient {
  readonly signal: AbortSignal
}

/** Options of `AsterResponse.toResponse()`. */
export interface ToResponseOptions {
  /** Request method: a `HEAD` is answered without a body. */
  method?: string
  /** Receives the failure of a streaming body after the headers were sent. */
  onStreamError?: (err: ResponseStreamError) => void
  /** Cuts the failed body without a reason, for `Bun.serve`, which would print it. */
  silentStreamAbort?: boolean
}

/** `Bun.file()` seen structurally (an in-memory `Blob` has no `name`). */
export interface LazyFile extends Blob {
  /** File path. */
  name: string
  /** Tells whether the file exists on disk. */
  exists(): Promise<boolean>
  /** Present on `BunFile`: also resolves for a `slice()` (see `ready()`). */
  stat?(): Promise<unknown>
  /** `Blob.slice()` (outside the `Blob` types used here): relative to the slice itself. */
  slice(start: number, end: number): Blob
}

/** Byte range of `FileBody.open()`, as in `fs.createReadStream`. */
export interface FileBodyOptions {
  /** First byte. Default: 0. */
  start?: number
  /** Last byte, inclusive. Default: the end of the file. */
  end?: number
}
