import type { ServerResponse } from 'http'
import type { RequestLimits } from './request'

/** `code` of every `BodyReadError`. */
export type BodyErrorCode = 'BODY_TOO_LARGE' | 'INVALID_BODY' | 'BODY_TIMEOUT' | 'BODY_ABORTED'

/** What happens to the rest of an upload that went over the limit. */
export interface DrainOptions {
  /** Bytes still read and discarded before the upload is cut. */
  cap?: number
  /** Longest time (ms) the discarding may take. */
  timeoutMs?: number
}

/** `DrainOptions` of a Node message. */
export interface MessageDrainOptions extends DrainOptions {
  /** Response of the message: the socket is only closed once it was sent. */
  output?: ServerResponse
}

/** Options of `BodyTooLargeError`. */
export interface BodyLimitOptions {
  /** `true` when the exceeded limit is the one of a `getBody({ maxBytes })` call. */
  perCall?: boolean
}

/** Reader drained by `BodyLimit.drain()` (subset of `ReadableStreamDefaultReader`). */
export interface DrainableReader {
  read(): Promise<{ done: boolean, value?: Uint8Array }>
  cancel(): Promise<void>
}

/** Body settings of one request (`AsterRequest`), read when the body is read. */
export interface BodySettings {
  readonly limits: RequestLimits | undefined
  getDrainOptions(): DrainOptions
}
