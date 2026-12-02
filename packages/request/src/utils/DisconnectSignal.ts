import type { ClosableInput, ClosableOutput } from '../types/disconnectSignal'

/**
 * `AbortSignal` aborted when the client disconnects before the end of the response
 * (Node, Express and Fastify adapters; Bun uses the native `request.signal`).
 *
 * Only meaningful before the end of the response: after it finishes, the signal no longer
 * aborts (on Bun, the native signal may abort after the send; ignore it there).
 */
export const DisconnectSignal = {
  /**
   * Signal bound to the `'close'` of `output`: aborts if the connection closes before
   * `writableFinished`. A response already closed/destroyed (or with a destroyed
   * socket) and not finished aborts at once, even when read late. With `input`,
   * it also aborts on the request `'close'` with an incomplete body (cut upload).
   */
  from(output: ClosableOutput, input?: ClosableInput): AbortSignal {
    const controller = new AbortController()
    const abort = () => {
      if (!output.writableFinished && !controller.signal.aborted) controller.abort(new DOMException('The client closed the connection', 'AbortError'))
    }
    if (output.destroyed || output.closed === true || output.socket?.destroyed === true) {
      abort()
      return controller.signal
    }
    output.once('close', abort)
    input?.once('close', () => {
      if (!input.complete) abort()
    })
    return controller.signal
  },

  /** Signal that never aborts (base without `getSignal`). */
  never(): AbortSignal {
    return new AbortController().signal
  }
}
