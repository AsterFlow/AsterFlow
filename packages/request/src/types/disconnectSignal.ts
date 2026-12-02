import type { IncomingMessage, ServerResponse } from 'http'

/** `ServerResponse` seen structurally (only what the signal uses). */
export type ClosableOutput = Pick<ServerResponse, 'writableFinished' | 'destroyed' | 'once'> & {
  /** `true` after the response was closed. */
  closed?: boolean
  /** Underlying socket; `destroyed` means the connection ended. */
  socket?: { destroyed?: boolean } | null
}
/** `IncomingMessage` seen structurally: aborts early when the upload is cut. */
export type ClosableInput = Pick<IncomingMessage, 'complete' | 'once'>
