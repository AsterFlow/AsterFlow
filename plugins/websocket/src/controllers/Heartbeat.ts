import type { HeartbeatTarget } from '../types/heartbeat'

/**
 * Periodic ping/pong (the pattern from the `ws` README): whoever did not answer the previous
 * ping is dropped. The interval uses `unref()` and does not keep the process alive.
 */
export class Heartbeat {
  readonly #targets = new Set<HeartbeatTarget>()
  #timer: ReturnType<typeof setInterval> | undefined

  constructor(readonly interval: number) {}

  get running(): boolean { return this.#timer !== undefined }
  get size(): number { return this.#targets.size }

  track(target: HeartbeatTarget): void { this.#targets.add(target) }
  untrack(target: HeartbeatTarget): void { this.#targets.delete(target) }

  start(): void {
    if (this.#timer || this.interval <= 0) return
    this.#timer = setInterval(() => this.tick(), this.interval)
    this.#timer.unref?.()
  }

  stop(): void {
    clearInterval(this.#timer)
    this.#timer = undefined
    this.#targets.clear()
  }

  tick(): void {
    // Removing the current element while iterating a Set is safe
    for (const target of this.#targets) {
      if (!target.isAlive) {
        this.#targets.delete(target)
        target.terminate()
        continue
      }
      target.isAlive = false
      target.ping()
    }
  }
}
