import type { FileHandle } from 'fs/promises'
import type { ReadStream } from 'fs'
import type { FileBodyOptions } from '../types/fileBody'

/**
 * Body that owns a file descriptor (`FileHandle`): the file is
 * opened once (`FileBody.open`) and the fd is released at the end of the send, on
 * client abort or when the response discards the body (`HEAD`, 204/304),
 * without reopening by path. It is an `AsyncIterable<Uint8Array>` with `destroy()`, so
 * `response.stream(body, { length: body.size })` works on every adapter
 * (Node/Express/Fastify: `pipeline`; Bun: becomes a `ReadableStream`).
 *
 * Bun: `Bun.serve` sendfile only applies to `Bun.file(path)`; an already open fd
 * is sent by a streaming read. For sendfile on Bun, use
 * `response.stream(Bun.file(body.path))` and `await body.close()`.
 *
 * `size` is a snapshot of `stat()` at open time: if the file is truncated
 * during the send, the stream ends before the declared `Content-Length` and the
 * connection is closed (the client sees an incomplete body).
 *
 * Once handed to `response.file()`/`stream()`, the response owns the fd: if the
 * handler throws afterwards, the error response replaces the body and the fd is released.
 * A `FileBody` opened and never handed to the response is not released by itself:
 * use `try/finally` with `await body.close()`. `whenClosed` resolves when the
 * fd has been released.
 */
export class FileBody implements AsyncIterable<Uint8Array> {
  #stream: ReadStream | undefined = undefined
  #closed = false
  #closing: Promise<void> | undefined = undefined
  #markClosed!: () => void
  /** Resolves when the fd was released (end of send, abort, `close()`/`destroy()`). Never rejects. */
  readonly whenClosed: Promise<void> = new Promise<void>((resolve) => { this.#markClosed = resolve })

  private constructor(
    readonly path: string,
    readonly handle: FileHandle,
    /** Bytes that will be sent (already accounting for `start`/`end`). */
    readonly size: number,
    private readonly range: FileBodyOptions
  ) {}

  /** Opens `path` and reads the size. Rejects with the original error (e.g. ENOENT) without leaving an fd open. */
  static async open(path: string, options: FileBodyOptions = {}): Promise<FileBody> {
    const { open } = await import('fs/promises')
    return FileBody.fromHandle(path, await open(path, 'r'), options)
  }

  /**
   * Takes ownership of an already open `FileHandle` (e.g. opened by whoever validated
   * the file). If `stat()` fails, the handle is closed and the error rethrown.
   */
  static async fromHandle(path: string, handle: FileHandle, options: FileBodyOptions = {}): Promise<FileBody> {
    try {
      const { size: total } = await handle.stat()
      const start = options.start ?? 0
      const end = Math.min(options.end ?? total - 1, total - 1)
      FileBody.checkRange(start, options.end, total)
      return new FileBody(path, handle, Math.max(0, end - start + 1), options)
    } catch (err) {
      await handle.close()
      throw err
    }
  }

  /**
   * Validates the range against the `total` size: non-negative integers, `start <= end`
   * and `start` inside the file (an empty file only accepts the default range).
   * Throws `RangeError` (the static plugin can turn it into a 416).
   */
  static checkRange(start: number, end: number | undefined, total: number): void {
    const bad = (n: number) => !Number.isInteger(n) || n < 0
    if (bad(start) || (end !== undefined && (bad(end) || end < start))) {
      throw new RangeError(`[FileBody] Invalid range start=${start} end=${end}`)
    }
    if (start > 0 && start >= total) {
      throw new RangeError(`[FileBody] Range start ${start} is beyond the file size ${total}`)
    }
  }

  /** Numeric descriptor (for whoever needs `fstat` etc.). */
  get fd(): number { return this.handle.fd }

  /** `true` after the fd was released. */
  get closed(): boolean { return this.#closed }

  [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
    if (this.#closing || this.#stream) throw new Error('[FileBody] Body was already consumed or closed')
    // `autoClose`: the fd closes at the end, on error and on `destroy()` (`pipeline` abort).
    this.#stream = this.handle.createReadStream({ ...this.range, autoClose: true })
    this.#stream.once('close', () => { this.#setClosed() })
    return this.#stream[Symbol.asyncIterator]() as AsyncIterator<Uint8Array>
  }

  /**
   * Releases the fd without reading (called by `ResponseStream.discard`, on cancellation
   * and when the response replaces the body). Idempotent. `close()` never rejects,
   * so the promise dropped here does not produce an unobserved rejection.
   */
  destroy(): void {
    void this.close()
  }

  /**
   * Closes the fd and resolves only after it was actually released (with a started
   * stream, on the stream `'close'`). Idempotent; safe after the end of the
   * send. Never rejects (a failure of the handle `close()` is ignored).
   */
  async close(): Promise<void> {
    const stream = this.#stream
    if (stream) {
      // `#closed`/`whenClosed` change only on the stream `'close'` (see the iterator); a repeated destroy() is a no-op.
      stream.destroy()
      return this.whenClosed
    }
    this.#closing ??= this.#release()
    return this.#closing
  }

  async #release(): Promise<void> {
    try {
      await this.handle.close()
    } catch {
      // fd already closed elsewhere (EBADF): nothing left to release
    }
    this.#setClosed()
  }

  #setClosed(): void {
    this.#closed = true
    this.#markClosed()
  }
}
