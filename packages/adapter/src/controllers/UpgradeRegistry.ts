import type { WebSocketHandler } from 'bun'
import type { Runtime, UpgradeContext, UpgradeHandler } from '../types/adapter'

/**
 * Upgrade (WebSocket) handlers of an app, stored in `adapter.upgrades`.
 *
 * `Adapter.clone()` creates one per app; the adapters consult it on Node's `'upgrade'`
 * event (attached only when a handler exists) or in Bun's `fetch`. On Bun, the
 * socket handlers (`open`/`message`/...) go into `Bun.serve({ websocket })`:
 * register them with `setBunWebSocket()` before `listen()` (e.g. in the
 * plugin's `beforeInitialize` hook).
 */
export class UpgradeRegistry<Type extends Runtime = Runtime> {
  readonly #handlers = new Set<UpgradeHandler<Type>>()
  readonly #listeners = new Set<() => void>()
  #bunWebSocket: WebSocketHandler<unknown> | undefined = undefined

  /** Number of registered handlers. */
  get size(): number {
    return this.#handlers.size
  }

  /** Bun socket handlers registered by `setBunWebSocket()`. */
  get bunWebSocket(): WebSocketHandler<unknown> | undefined {
    return this.#bunWebSocket
  }

  /** Registers a handler; returns the function that removes it. */
  add(handler: UpgradeHandler<Type>): () => void {
    this.#handlers.add(handler)
    this.#notify()
    return () => {
      if (this.#handlers.delete(handler)) this.#notify()
    }
  }

  /** Runs the handlers in registration order until one returns `true`. */
  async run(context: UpgradeContext<Type>): Promise<boolean> {
    for (const handler of [...this.#handlers]) {
      if (await handler(context)) return true
    }
    return false
  }

  /** Sets the `websocket` of `Bun.serve`. Only one per app: a second registration throws. */
  setBunWebSocket<Data>(handler: WebSocketHandler<Data>): void {
    if (this.#bunWebSocket) throw new Error('A Bun websocket handler is already registered for this app; only one is supported')
    this.#bunWebSocket = handler as WebSocketHandler<unknown>
    this.#notify()
  }

  /**
   * Replaces (or sets) this app's `Bun.serve` `websocket` without throwing. With the
   * server running, the Bun adapter calls `server.reload()`; the handler also applies
   * to later `listen()` calls (the registration survives `close()`). The reload
   * applies to new connections; sockets already open keep the previous handler.
   */
  replaceBunWebSocket<Data>(handler: WebSocketHandler<Data>): void {
    if (this.#bunWebSocket === handler) return
    this.#bunWebSocket = handler as WebSocketHandler<unknown>
    this.#notify()
  }

  /** Removes the registered `websocket`: the next `listen()` starts without it (with the server running, Bun keeps the current one). */
  clearBunWebSocket(): void {
    if (!this.#bunWebSocket) return
    this.#bunWebSocket = undefined
    this.#notify()
  }

  /** Notifies when handlers change (used by the adapters to attach the listener after `listen()`). */
  onChange(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  #notify(): void {
    for (const listener of [...this.#listeners]) listener()
  }
}
