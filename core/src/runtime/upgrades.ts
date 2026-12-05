import type { BunSocket, UpgradeContext, UpgradeHandler } from '../types/runtime'

/**
 * Upgrade (WebSocket) handlers of an app, stored in `app.adapter.upgrades`.
 *
 * Node consults it on the `'upgrade'` event (attached only when a handler exists),
 * Bun in its `fetch`. On Bun the socket handlers (`open`/`message`/...) are given
 * to `set()` before `listen()`, which passes them to `Bun.serve({ websocket })`.
 * Without them Bun cannot upgrade: the handlers never run and the request is routed normally.
 * A handler that returns `true` on Bun must have called `server.upgrade()` successfully, or the app answers 500.
 */
export class UpgradeRegistry {
  readonly #handlers = new Set<UpgradeHandler>()
  readonly #listeners = new Set<() => void>()
  #socket: BunSocket | undefined = undefined
  /** Set by Bun while it serves the app: its socket handlers can no longer change. */
  serving = false

  /** Number of registered handlers. */
  get size(): number {
    return this.#handlers.size
  }

  /** Socket handlers of `Bun.serve` given to `set()`. */
  get socket(): BunSocket | undefined {
    return this.#socket
  }

  /**
   * Sets (or, with `undefined`, clears) the socket handlers of `Bun.serve`; ignored on Node.
   *
   * @typeParam Data - `ws.data`: what the upgrade handler passed to `server.upgrade(raw, { data })`.
   * @param handler - Socket handlers, or `undefined`.
   * @throws While Bun serves the app: set them before `listen()`.
   */
  set<Data>(handler: BunSocket<Data> | undefined): void {
    if (this.#socket === handler) return
    if (this.serving) throw new Error('Bun websocket handlers must be set before listen()')
    this.#socket = handler as BunSocket | undefined
  }

  /** Registers a handler; returns the function that removes it. */
  add(handler: UpgradeHandler): () => void {
    this.#handlers.add(handler)
    this.#notify()
    return () => {
      if (this.#handlers.delete(handler)) this.#notify()
    }
  }

  /** Runs the handlers in registration order until one returns `true`. */
  async run(context: UpgradeContext): Promise<boolean> {
    for (const handler of [...this.#handlers]) {
      if (await handler(context)) return true
    }
    return false
  }

  /** Notifies when handlers change; returns the function that stops it. */
  onChange(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  #notify(): void {
    for (const listener of [...this.#listeners]) listener()
  }
}
