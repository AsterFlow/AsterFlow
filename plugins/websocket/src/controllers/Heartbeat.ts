/** Socket que responde a ping (ver `NodeTransport`). */
export interface HeartbeatTarget {
  isAlive: boolean
  ping(): void
  terminate(): void
}

/**
 * Ping/pong periódico (padrão do README do `ws`): quem não respondeu ao ping
 * anterior é derrubado. O intervalo usa `unref()` e não segura o processo.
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
    // Remover o elemento atual durante a iteração de um Set é seguro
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
