import type { BodyLimitOptions, DrainOptions, DrainableReader } from '../types/bodyLimit'
import type { RequestLimits } from '../types/request'
import { BodyTimeoutError, BodyTooLargeError } from '../controllers/BodyReadError'

/** Default of `maxBodyBytes`: 1 MiB. `Infinity` turns the limit off. */
export const DEFAULT_MAX_BODY_BYTES = 1024 * 1024

/** Default of `bodyTimeoutMs`. */
const DEFAULT_BODY_TIMEOUT_MS = 30_000

/** Longest delay of a timer: above it (`Infinity` included) `setTimeout` fires at once. */
export const MAX_TIMER_MS = 2 ** 31 - 1

/**
 * Refuses a setting that would silently turn a limit off (`NaN`, `'1mb'`) or refuse everything.
 *
 * @param name - Setting named in the message.
 * @param value - `undefined` (the default), a number from 0, or `Infinity`.
 * @param unit - What the number counts.
 * @returns The same value.
 * @throws {TypeError} For anything else.
 */
export function checkBodySetting(name: string, value: number | undefined, unit: 'bytes' | 'milliseconds' = 'bytes'): number | undefined {
  if (value === undefined || (typeof value === 'number' && value >= 0)) return value
  throw new TypeError(`${name} must be a number of ${unit} (or Infinity), received ${typeof value === 'string' ? JSON.stringify(value) : String(value)}`)
}

/**
 * Checks every number of `request.limits` (see `checkBodySetting`).
 *
 * @param limits - Limits about to be used.
 * @throws {TypeError} When one is not a number from 0 or `Infinity`.
 */
export function checkLimits(limits: RequestLimits): void {
  checkBodySetting('request.limits.maxBodyBytes', limits.maxBodyBytes)
  checkBodySetting('request.limits.drainCap', limits.drainCap)
  checkBodySetting('request.limits.drainTimeoutMs', limits.drainTimeoutMs, 'milliseconds')
  checkBodySetting('request.limits.bodyTimeoutMs', limits.bodyTimeoutMs, 'milliseconds')
}

/** Limits of a body: its bytes and the time it may take (`Infinity`: no limit). */
export const BodyLimit = {
  /** Throws `BodyTooLargeError` when the declared `Content-Length` is already above the limit. */
  checkDeclared(contentLength: string | undefined, limit: number, options?: BodyLimitOptions): void {
    if (contentLength !== undefined && Number(contentLength) > limit) throw new BodyTooLargeError(limit, options)
  },

  /**
   * Passes the bytes through and fails with `BodyTooLargeError` as soon as the total goes
   * above the limit, which also covers chunked bodies. Without a limit it returns `source`.
   */
  stream(source: ReadableStream<Uint8Array>, limit: number, contentLength?: string, drain?: DrainOptions): ReadableStream<Uint8Array> {
    if (limit === Infinity) return source
    try {
      BodyLimit.checkDeclared(contentLength, limit)
    } catch (err) {
      void source.cancel().catch(() => undefined)
      return new ReadableStream<Uint8Array>({ start: (controller) => controller.error(err) })
    }
    let total = 0
    const reader = source.getReader()
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { done, value } = await reader.read()
        if (done) return controller.close()
        total += value.byteLength
        if (total > limit) {
          void BodyLimit.drain(reader, drain)
          return controller.error(new BodyTooLargeError(limit))
        }
        controller.enqueue(value)
      },
      cancel(reason) {
        return reader.cancel(reason)
      }
    })
  },

  /**
   * Discards up to `cap` bytes (default 0: cut the upload at once) for at most
   * `timeoutMs` (default 1 s) and cancels the reader. Never rejects.
   */
  async drain(reader: DrainableReader, { cap = 0, timeoutMs = 1000 }: DrainOptions = {}): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      if (cap > 0) {
        const expired = new Promise<'timeout'>((resolve) => {
          timer = setTimeout(() => resolve('timeout'), Math.min(timeoutMs, MAX_TIMER_MS))
        })
        for (let drained = 0; drained < cap;) {
          const result = await Promise.race([reader.read(), expired])
          if (result === 'timeout') break
          if (result.done) return
          drained += result.value?.byteLength ?? 0
        }
      }
      await reader.cancel()
    } catch {
      // The source already failed: nothing left to discard.
    } finally {
      clearTimeout(timer)
    }
  },

  /** Reads the whole stream, honoring the limit. */
  async bytes(source: ReadableStream<Uint8Array>, limit: number, drain?: DrainOptions): Promise<Uint8Array> {
    return new Uint8Array(await new Response(BodyLimit.stream(source, limit, undefined, drain)).arrayBuffer())
  },

  /**
   * Calls `expire` with a `BodyTimeoutError` unless the returned function, which stops the
   * timer, is called first.
   */
  timeout(timeoutMs = DEFAULT_BODY_TIMEOUT_MS, expire: (err: BodyTimeoutError) => void): () => void {
    if (timeoutMs === Infinity) return () => undefined
    const timer = setTimeout(() => expire(new BodyTimeoutError(timeoutMs)), Math.min(timeoutMs, MAX_TIMER_MS))
    timer.unref?.()
    return () => clearTimeout(timer)
  }
}
