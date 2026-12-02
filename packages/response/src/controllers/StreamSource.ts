import type { StreamBody } from '../types/response'
import type { ChunkResult, DestroyableStream } from '../types/responseStream'

const encoder = new TextEncoder()

/**
 * A streaming body read chunk by chunk, as bytes, by every transport. It may be cancelled
 * while a read is pending: the read ends at once, even if the source never answers.
 *
 * @internal
 */
export class StreamSource {
  readonly #read: () => Promise<ChunkResult>
  readonly #release: (reason?: unknown) => unknown
  #pending: ((chunk: undefined) => void) | undefined = undefined
  #cancelled = false
  #failed = false

  constructor(body: StreamBody) {
    if (body instanceof Blob || body instanceof ReadableStream) {
      const reader = (body instanceof Blob ? body.stream() : body).getReader()
      this.#read = () => reader.read()
      this.#release = (reason) => reader.cancel(reason)
      return
    }
    const iterator = body[Symbol.asyncIterator]()
    this.#read = async () => iterator.next()
    // `return()` waits for a pending `next()`, which never settles on an idle source:
    // whatever has a `destroy()` is released directly.
    this.#release = (reason) => StreamSource.destroy(body) || iterator.return?.(reason)
  }

  /** Reading the source failed (as opposed to the client leaving). */
  get failed(): boolean {
    return this.#failed
  }

  /** `cancel()` was called. */
  get cancelled(): boolean {
    return this.#cancelled
  }

  /**
   * Next chunk that is not empty, or `undefined` at the end (and after `cancel()`).
   * When it rejects, the source was released.
   */
  async next(): Promise<Uint8Array | undefined> {
    try {
      for (;;) {
        if (this.#cancelled) return undefined
        const result = await new Promise<ChunkResult | undefined>((resolve, reject) => {
          this.#pending = resolve
          this.#read().then(resolve, reject)
        })
        if (!result || result.done) return undefined
        const chunk = StreamSource.toBytes(result.value)
        if (chunk.byteLength > 0) return chunk
      }
    } catch (err) {
      this.#failed = true
      void this.cancel(err)
      throw err
    }
  }

  /** Ends the pending read and releases the source. Never rejects. */
  async cancel(reason?: unknown): Promise<void> {
    if (this.#cancelled) return
    this.#cancelled = true
    this.#pending?.(undefined)
    try {
      await this.#release(reason)
    } catch {
      // The source already failed or was closed: nothing left to release.
    }
  }

  /** `first` and then the rest of the source. */
  async *chunks(first: Promise<Uint8Array | undefined>): AsyncGenerator<Uint8Array, void, undefined> {
    for (let chunk = await first; chunk; chunk = await this.next()) yield chunk
  }

  /**
   * A chunk as bytes.
   *
   * @throws {TypeError} For a value that is neither text nor bytes.
   */
  static toBytes(chunk: unknown): Uint8Array {
    if (chunk instanceof Uint8Array) return chunk
    if (typeof chunk === 'string') return encoder.encode(chunk)
    if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk)
    if (ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    const type = typeof chunk === 'object' && chunk !== null ? chunk.constructor?.name ?? 'object' : chunk === null ? 'null' : typeof chunk
    throw new TypeError(`A stream chunk must be text or bytes, received ${type}: serialize it first (JSON.stringify)`)
  }

  /** `destroy()` of a Node `Readable` (structural). `true` if the source had `destroy`. */
  static destroy(body: object): boolean {
    if (!('destroy' in body) || typeof body.destroy !== 'function') return false
    ;(body as DestroyableStream).destroy()
    return true
  }
}
