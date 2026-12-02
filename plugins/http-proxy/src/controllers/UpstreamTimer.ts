/**
 * Deadline for the upstream to answer. It only runs while the upstream is the one
 * being waited for: it stops while a chunk of the upload is awaited from the client
 * and starts over when the chunk is handed on.
 */
export class UpstreamTimer {
  #timer: ReturnType<typeof setTimeout> | undefined
  #stopped = false
  /** Why the upload could not be read. The transports report it as their own connection error. */
  uploadError: unknown

  /**
   * @param ms - Deadline in milliseconds; 0 turns it off.
   * @param onTimeout - Called once when the deadline passes.
   */
  constructor(readonly ms: number, readonly onTimeout: () => void) {}

  /** Starts over, unless the timer was stopped. */
  start(): void {
    if (this.#stopped || this.ms <= 0) return
    clearTimeout(this.#timer)
    this.#timer = setTimeout(this.onTimeout, this.ms)
  }

  /** The upstream answered or failed: never fires again, even with the upload still going. */
  stop(): void {
    this.#stopped = true
    clearTimeout(this.#timer)
  }

  /**
   * Passes the upload through, pausing the deadline while the client is slow and keeping its failure.
   *
   * @param body - Request body stream.
   * @returns A stream with the same chunks.
   */
  watch(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
    const reader = body.getReader()
    return new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        clearTimeout(this.#timer)
        try {
          const { done, value } = await reader.read()
          if (done) controller.close()
          else controller.enqueue(value)
        } catch (error) {
          this.uploadError = error
          controller.error(error)
        } finally {
          this.start()
        }
      },
      cancel: (reason) => reader.cancel(reason)
    }, { highWaterMark: 0 })
  }
}
