import { BodyTimeoutError } from '../controllers/BodyReadError'
import { DEFAULT_BODY_TIMEOUT_MS, MAX_TIMER_MS } from './BodyLimit'

/**
 * Calls `expire` with a `BodyTimeoutError` unless the returned function is called first.
 *
 * @param timeoutMs - Deadline (default 30 s); `Infinity` never expires.
 * @param expire - Receives the error.
 * @returns Stops the timer.
 */
export function startBodyTimeout(timeoutMs = DEFAULT_BODY_TIMEOUT_MS, expire: (err: BodyTimeoutError) => void): () => void {
  if (timeoutMs === Infinity) return () => undefined
  const timer = setTimeout(() => expire(new BodyTimeoutError(timeoutMs)), Math.min(timeoutMs, MAX_TIMER_MS))
  timer.unref?.()
  return () => clearTimeout(timer)
}
