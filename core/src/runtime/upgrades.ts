import type { WebSocketHandler } from 'bun'
import type { UpgradeContext, UpgradeHandler } from '../types/runtime'

/**
 * Upgrade (WebSocket) handlers of an app, stored in `app.adapter.upgrades`.
 *
 * Node consults it on the `'upgrade'` event (attached only when a handler exists),
 * Bun in its `fetch`. On Bun the socket handlers (`open`/`message`/...) are given
 * to `set()`: before `listen()` they go into `Bun.serve({ websocket })`, later
 * they are installed with `server.reload()` (new connections only).
 */
export class UpgradeRegistry {
  readonly #handlers = new Set<UpgradeHandler>()
  readonly #listeners = new Set<() => void>()
  #socket: WebSocketHandler<unknown> | undefined = undefined

  /** Number of registered handlers. */
  get size(): number {
    return this.#handlers.size
  }

  /** Socket handlers of `Bun.serve` given to `set()`. */
  get socket(): WebSocketHandler<unknown> | undefined {
    return this.#socket
  }

  /**
   * Sets (or, with `undefined`, clears) the socket handlers of `Bun.serve`; ignored on Node.
   * Clearing them while the server runs applies on the next `listen()`: Bun cannot drop them on reload.
   *
   * @typeParam Data - `ws.data`: what the upgrade handler passed to `server.upgrade(raw, { data })`.
   * @param handler - Socket handlers, or `undefined`.
   */
  set<Data>(handler: WebSocketHandler<Data> | undefined): void {
    if (this.#socket === handler) return
    this.#socket = handler as WebSocketHandler<unknown> | undefined
    this.#notify()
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

  /** Notifies when handlers or the socket change; returns the function that stops it. */
  onChange(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  #notify(): void {
    for (const listener of [...this.#listeners]) listener()
  }
}
