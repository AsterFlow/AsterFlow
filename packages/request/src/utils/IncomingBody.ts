import type { MessageDrainOptions } from '../types/bodyLimit'
import type { IncomingMessage } from 'http'
import { BodyAbortedError } from '../controllers/BodyReadError'
import { MAX_TIMER_MS } from './BodyLimit'

/** Bytes discarded by `drain()` without an explicit `cap`. */
const DRAIN_CAP = 64 * 1024
/** Deadline (ms) of `drain()` without an explicit `timeoutMs`. */
const DRAIN_TIMEOUT_MS = 1000

/** Raw body of an `IncomingMessage` (Node, Express, Fastify) as a Web stream, delivered once. */
export class IncomingBody {
  static readonly #claimed = new WeakSet<IncomingMessage>()

  /**
   * Chunk as a `Uint8Array`. Slices of a pooled buffer are copied, so whoever keeps the
   * chunk does not see its bytes change; exclusive buffers are passed without a copy.
   */
  static toBytes(chunk: Buffer | string): Uint8Array {
    if (typeof chunk === 'string') return new TextEncoder().encode(chunk)
    if (chunk.buffer.byteLength > chunk.byteLength) return Uint8Array.prototype.slice.call(chunk)
    return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
  }

  /**
   * Discards the rest of the body, up to `cap` bytes. Past that (endless upload) the read
   * stops and the message is destroyed, which closes the socket: once `output` was sent, so
   * the error response goes out whole, or after `timeoutMs` without an `output`.
   */
  static drain(message: IncomingMessage, { cap = DRAIN_CAP, timeoutMs = DRAIN_TIMEOUT_MS, output }: MessageDrainOptions = {}): void {
    let drained = 0
    message.on('error', () => undefined)
    const onData = (chunk: Buffer | string) => {
      drained += chunk.length
      if (drained <= cap) return
      message.off('data', onData)
      message.pause()
      if (output) {
        if (output.writableFinished) message.destroy()
        else output.once('finish', () => message.destroy())
        return
      }
      const timer = setTimeout(() => message.destroy(), Math.min(timeoutMs, MAX_TIMER_MS))
      timer.unref?.()
      if (typeof message.socket?.once === 'function') message.socket.once('close', () => clearTimeout(timer))
    }
    message.on('data', onData)
    message.resume()
  }

  /** `true` when the body was already delivered by `stream()`. */
  static isClaimed(message: IncomingMessage): boolean {
    return IncomingBody.#claimed.has(message)
  }

  /** `true` when there is no whole body left to read (consumed, being read, destroyed, or not a stream at all). */
  static isConsumed(message: IncomingMessage): boolean {
    return typeof message.on !== 'function' || IncomingBody.isClaimed(message) || message.readableEnded || message.destroyed || message.readableDidRead === true
  }

  /**
   * Body stream, read on demand with backpressure, or `null` when it was already consumed.
   * Unlike `Readable.toWeb`, cancelling it does not destroy the message: the rest is
   * discarded by `drain()` and the socket stays usable for the response.
   */
  static stream(message: IncomingMessage, drain?: MessageDrainOptions): ReadableStream<Uint8Array> | null {
    if (IncomingBody.isConsumed(message)) return null
    IncomingBody.#claimed.add(message)

    let detach = (): void => undefined
    return new ReadableStream<Uint8Array>({
      start(controller) {
        const onData = (chunk: Buffer | string) => {
          controller.enqueue(IncomingBody.toBytes(chunk))
          if ((controller.desiredSize ?? 0) <= 0) message.pause()
        }
        const onEnd = () => {
          detach()
          controller.close()
        }
        const onError = (err: Error) => {
          detach()
          controller.error(err)
        }
        const onClose = () => onError(new BodyAbortedError())
        detach = () => {
          message.off('data', onData)
          message.off('end', onEnd)
          message.off('error', onError)
          message.off('close', onClose)
        }
        message.on('data', onData)
        message.once('end', onEnd)
        message.once('error', onError)
        message.once('close', onClose)
        message.pause()
      },
      pull() {
        message.resume()
      },
      cancel() {
        detach()
        IncomingBody.drain(message, drain)
      }
    }, { highWaterMark: 1 })
  }

  /** Stream of already buffered bytes (body read earlier by `getBody()`). */
  static fromBuffer(bytes: Promise<Uint8Array>): ReadableStream<Uint8Array> {
    return new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          const chunk = await bytes
          if (chunk.byteLength > 0) controller.enqueue(new Uint8Array(chunk))
          controller.close()
        } catch (err) {
          controller.error(err)
        }
      }
    })
  }
}
