/**
 * Deadline for the upstream to answer. It only runs while the upstream is the one being
 * waited for: it pauses while a chunk of the upload is awaited from the client and starts
 * over when the chunk is handed on. Bun's `fetch` has no timeout option at all, and undici's
 * `headersTimeout`/`bodyTimeout` never pause for a slow client, so the proxy keeps its own.
 *
 * @param ms - Deadline in milliseconds; 0 turns it off.
 * @param onTimeout - Called once when the deadline passes.
 */
export function deadline(ms: number, onTimeout: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  const start = () => {
    if (stopped || ms <= 0) return
    clearTimeout(timer)
    timer = setTimeout(onTimeout, ms)
  }
  return {
    start,
    /** The upstream answered or failed: never fires again, even with the upload still going. */
    stop() {
      stopped = true
      clearTimeout(timer)
    },
    /** Passes the upload through, pausing the deadline while the client is slow; `onError` gets a failed read. */
    watch(body: ReadableStream<Uint8Array>, onError: (error: unknown) => void): ReadableStream<Uint8Array> {
      const reader = body.getReader()
      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          clearTimeout(timer)
          try {
            const { done, value } = await reader.read()
            if (done) controller.close()
            else controller.enqueue(value)
          } catch (error) {
            onError(error)
            controller.error(error)
          } finally {
            start()
          }
        },
        cancel: (reason) => reader.cancel(reason)
      }, { highWaterMark: 0 })
    }
  }
}
