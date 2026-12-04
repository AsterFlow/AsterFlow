import type { Writable } from 'stream'
import type { StreamBody } from '../types/response'
import type { ChunkResult, DestroyableStream, LazyFile, ResponseClient } from '../types/responseStream'

const encoder = new TextEncoder()

/** Statuses that never carry a body (the Fetch API `Response` throws if there is one). */
const NULL_BODY_STATUS = new Set([101, 103, 204, 205, 304])

/**
 * A streaming body that could not be sent, when there is no 500 to answer: the headers
 * already went out, or the client left. `aborted` is `true` when the client
 * closed the connection (expected case, logged at `debug` by the adapter).
 */
export class ResponseStreamError extends Error {
  override readonly name = 'ResponseStreamError'
  readonly aborted: boolean

  constructor(message: string, options: { cause: unknown, aborted: boolean }) {
    super(message, { cause: options.cause })
    this.aborted = options.aborted
  }

  /** The client left before the body ended. */
  static clientLeft(cause?: unknown): ResponseStreamError {
    return new ResponseStreamError('Client closed the connection while streaming the response', { cause, aborted: true })
  }

  /** The source failed. */
  static sourceFailed(cause: unknown): ResponseStreamError {
    return new ResponseStreamError('Failed to stream the response body', { cause, aborted: false })
  }
}

/**
 * Detection and conversion of streaming bodies (`StreamBody`) for each
 * transport: `ReadableStream`/`Blob` for the Fetch API and `pipeline` with
 * backpressure for Node's `ServerResponse`. A chunk that is neither text nor bytes
 * fails the stream on every transport.
 *
 * An instance (internal) is a body being read: creating it takes the reader, and it may be
 * cancelled while a read is pending, which ends at once even if the source never answers.
 *
 * @internal Shared with the official plugins.
 */
export class ResponseStream {
  readonly #read: () => Promise<ChunkResult>
  readonly #release: (reason?: unknown) => unknown
  #pending: ((chunk: undefined) => void) | undefined = undefined
  #cancelled = false
  /** Reading the source failed (as opposed to the client leaving). */
  #failed = false

  private constructor(body: StreamBody) {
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
    this.#release = (reason) => ResponseStream.#destroy(body) || iterator.return?.(reason)
  }

  /** `true` for `ReadableStream`, `Blob`/`Bun.file()` and any `AsyncIterable` (includes Node's `Readable`). */
  static isStream(value: unknown): value is StreamBody {
    if (typeof value !== 'object' || value === null) return false
    if (value instanceof ReadableStream || value instanceof Blob) return true
    return Symbol.asyncIterator in value && typeof value[Symbol.asyncIterator] === 'function'
  }

  /** Statuses that do not allow a body (101, 103, 204, 205, 304). */
  static isNullBodyStatus(status: number): boolean {
    return NULL_BODY_STATUS.has(status)
  }

  /**
   * Body accepted by the Fetch API `Response`. `ReadableStream` and `Blob` go through
   * untouched (Bun sends `Bun.file()` with sendfile); an `AsyncIterable` becomes
   * an on-demand (pull) `ReadableStream`, without `ReadableStream.from` (Node 20.6+).
   * If the iterable fails, `onError` receives a `ResponseStreamError` and the stream
   * is aborted with the original error (the client sees the body cut, not a clean
   * end). With `silentAbort` the abort carries no reason, for transports that
   * would print the error again (Bun.serve); use it only when `onError` already logs.
   */
  static toWeb(body: StreamBody, onError?: (err: ResponseStreamError) => void, options: { silentAbort?: boolean } = {}): ReadableStream<Uint8Array> | Blob {
    if (body instanceof ReadableStream || body instanceof Blob) return body

    return new ResponseStream(body).#web(undefined, onError, options)
  }

  /**
   * Body for the Fetch API `Response`, once the first chunk arrived: a source that fails before
   * it rejects with its own error, while a 500 can still be answered. A `Blob` is not read here.
   *
   * @param body - The source.
   * @param client - When it leaves, the source is released and this rejects with `ResponseStreamError`.
   * @param onError - Receives a later failure (see `toWeb()`).
   * @param options - See `toWeb()`. `immediate`: the stream starts with an empty chunk instead of
   * waiting, so the headers can leave.
   */
  static async open(body: StreamBody, client: ResponseClient, onError?: (err: ResponseStreamError) => void, options: { silentAbort?: boolean, immediate?: boolean } = {}): Promise<ReadableStream<Uint8Array> | Blob> {
    if (body instanceof Blob) {
      await ResponseStream.ready(body)
      return body
    }
    const { signal } = client
    const source = new ResponseStream(body)
    const leave = (): void => { void source.#cancel(signal.reason) }
    if (signal.aborted) leave()
    signal.addEventListener('abort', leave, { once: true })
    try {
      const first = options.immediate ? new Uint8Array() : await source.#next()
      if (source.#cancelled) throw ResponseStreamError.clientLeft(signal.reason)
      return source.#web(first ?? null, onError, options)
    } finally {
      signal.removeEventListener('abort', leave)
    }
  }

  /**
   * Checks a `Bun.file()` before the headers go out. Rejects with the open error (e.g.
   * `ENOENT`). `undefined` when there is nothing to check.
   */
  static ready(body: StreamBody): Promise<void> | undefined {
    if (!ResponseStream.isLazyFile(body)) return undefined
    return body.exists().then(async (exists) => {
      if (exists) return
      // A `Bun.file().slice()` reports `exists() === false` even with the file
      // present; `stat()` resolves on the original file (and rejects with the real ENOENT).
      if (typeof body.stat === 'function') {
        await body.stat()
        // `stat()` looks at the whole file: a slice outside the file (`slice(a, b)` with `a`
        // past the end, or `b` past the end) would have a `size` larger than the bytes read and the send would go out
        // truncated. Reading the last byte of the slice confirms it lies entirely inside the file.
        if (body.size > 0 && (await body.slice(body.size - 1, body.size).arrayBuffer()).byteLength === 0) {
          throw Object.assign(new RangeError(`The file slice of ${body.size} bytes is out of range for '${body.name}'`), { code: 'ERR_OUT_OF_RANGE' })
        }
        return
      }
      throw Object.assign(new Error(`ENOENT: no such file or directory, '${body.name}'`), { code: 'ENOENT' })
    })
  }

  /** Releases the source without reading it (status without a body, `HEAD`, aborted send). */
  static async discard(body: StreamBody): Promise<void> {
    try {
      if (body instanceof Blob) return
      if (body instanceof ReadableStream) {
        if (!body.locked) await body.cancel()
        return
      }
      if (ResponseStream.#destroy(body)) return
      await body[Symbol.asyncIterator]().return?.()
    } catch {
      // The source already failed or was closed: nothing left to release.
    }
  }

  /**
   * Sends the body to a `Writable` (the `ServerResponse`) with `pipeline`: backpressure, and
   * the source is released when the client leaves. `writeHead` is called once the first chunk
   * arrived, so a source that fails before it rejects with its own error and nothing was sent.
   * Later failures, and a client that left, are a `ResponseStreamError`. With `immediate` it is
   * called at once (it must also flush) and every failure is a later one.
   */
  static async pipe(body: StreamBody, output: Writable, writeHead: () => void, immediate = false): Promise<void> {
    await ResponseStream.ready(body)
    const { pipeline } = await import('stream/promises')
    const source = new ResponseStream(body)
    const leave = (): void => { void source.#cancel() }
    if (output.destroyed) leave()
    output.once('close', leave)
    try {
      const first = source.#next()
      if (immediate) first.catch(() => undefined)
      else {
        await first
        if (source.#cancelled) throw ResponseStreamError.clientLeft()
      }
      try {
        writeHead()
      } catch (err) {
        leave()
        throw err
      }
      await pipeline(source.#chunks(first), output).catch((err: unknown) => {
        throw source.#failed ? ResponseStreamError.sourceFailed(err) : ResponseStreamError.clientLeft(err)
      })
      // The read was ended by the client leaving, not by the source.
      if (!output.writableFinished) throw ResponseStreamError.clientLeft()
    } finally {
      output.off('close', leave)
    }
  }

  /**
   * On-demand stream over this source.
   *
   * @param first - Chunk already read; `null` when the source was empty, `undefined` when nothing was read.
   */
  #web(first: Uint8Array | null | undefined, onError?: (err: ResponseStreamError) => void, options: { silentAbort?: boolean } = {}): ReadableStream<Uint8Array> {
    return new ReadableStream<Uint8Array>({
      start: (controller) => {
        if (first) controller.enqueue(first)
        else if (first === null) controller.close()
      },
      pull: async (controller) => {
        try {
          const chunk = await this.#next()
          // `#cancel()` ended the pending read: nobody is listening.
          if (chunk) controller.enqueue(chunk)
          else if (!this.#cancelled) controller.close()
        } catch (err) {
          onError?.(ResponseStreamError.sourceFailed(err))
          // `silentAbort`: aborts without a reason (Bun.serve reprints the stack of
          // any reason to stderr); the client sees the same connection cut.
          controller.error(options.silentAbort ? undefined : err)
        }
      },
      cancel: (reason) => this.#cancel(reason)
    })
  }

  /**
   * Next chunk that is not empty, or `undefined` at the end (and after `#cancel()`).
   * When it rejects, the source was released.
   */
  async #next(): Promise<Uint8Array | undefined> {
    try {
      for (;;) {
        if (this.#cancelled) return undefined
        const result = await new Promise<ChunkResult | undefined>((resolve, reject) => {
          this.#pending = resolve
          this.#read().then(resolve, reject)
        })
        if (!result || result.done) return undefined
        const chunk = ResponseStream.#bytes(result.value)
        if (chunk.byteLength > 0) return chunk
      }
    } catch (err) {
      this.#failed = true
      void this.#cancel(err)
      throw err
    }
  }

  /** Ends the pending read and releases the source. Never rejects. */
  async #cancel(reason?: unknown): Promise<void> {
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
  async *#chunks(first: Promise<Uint8Array | undefined>): AsyncGenerator<Uint8Array, void, undefined> {
    for (let chunk = await first; chunk; chunk = await this.#next()) yield chunk
  }

  /**
   * A chunk as bytes.
   *
   * @throws {TypeError} For a value that is neither text nor bytes.
   */
  static #bytes(chunk: unknown): Uint8Array {
    if (chunk instanceof Uint8Array) return chunk
    if (typeof chunk === 'string') return encoder.encode(chunk)
    if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk)
    if (ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    const type = typeof chunk === 'object' && chunk !== null ? chunk.constructor?.name ?? 'object' : chunk === null ? 'null' : typeof chunk
    throw new TypeError(`A stream chunk must be text or bytes, received ${type}: serialize it first (JSON.stringify)`)
  }

  /** `destroy()` of a Node `Readable` (structural). `true` if the source had `destroy`. */
  static #destroy(body: object): boolean {
    if (!('destroy' in body) || typeof body.destroy !== 'function') return false
    ;(body as DestroyableStream).destroy()
    return true
  }

  private static isLazyFile(body: StreamBody): body is LazyFile {
    return body instanceof Blob && 'name' in body && typeof body.name === 'string' && 'exists' in body && typeof body.exists === 'function'
  }
}
