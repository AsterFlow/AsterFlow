import type { WebSocketHandler } from 'bun'
import type { Runtime, UpgradeContext, UpgradeHandler } from '../types/adapter'

/**
 * Handlers de upgrade (WebSocket) de um app, guardados em `adapter.upgrades`.
 *
 * O core cria um por app; os adapters o consultam no evento `'upgrade'` do
 * Node (anexado só quando existe handler) ou no `fetch` do Bun. No Bun, os
 * handlers de socket (`open`/`message`/...) vão no `Bun.serve({ websocket })`:
 * registre-os com `setBunWebSocket()` antes do `listen()` (ex.: no
 * `beforeInitialize` do plugin).
 */
export class UpgradeRegistry<Type extends Runtime = Runtime> {
  readonly #handlers = new Set<UpgradeHandler<Type>>()
  readonly #listeners = new Set<() => void>()
  #bunWebSocket: WebSocketHandler<unknown> | undefined = undefined

  /** Quantidade de handlers registrados. */
  get size(): number {
    return this.#handlers.size
  }

  /** Handlers de socket do Bun registrados por `setBunWebSocket()`. */
  get bunWebSocket(): WebSocketHandler<unknown> | undefined {
    return this.#bunWebSocket
  }

  /** Registra um handler; devolve a função que o remove. */
  add(handler: UpgradeHandler<Type>): () => void {
    this.#handlers.add(handler)
    this.#notify()
    return () => {
      if (this.#handlers.delete(handler)) this.#notify()
    }
  }

  /** Roda os handlers em ordem de registro até um devolver `true`. */
  async run(context: UpgradeContext<Type>): Promise<boolean> {
    for (const handler of [...this.#handlers]) {
      if (await handler(context)) return true
    }
    return false
  }

  /** Define o `websocket` do `Bun.serve`. Só um por app: um segundo registro lança. */
  setBunWebSocket<Data>(handler: WebSocketHandler<Data>): void {
    if (this.#bunWebSocket) throw new Error('A Bun websocket handler is already registered for this app; only one is supported')
    this.#bunWebSocket = handler as WebSocketHandler<unknown>
    this.#notify()
  }

  /**
   * Troca (ou define) o `websocket` do `Bun.serve` deste app sem lançar. Com o
   * servidor no ar, o adapter Bun faz `server.reload()`; o handler vale também
   * para os próximos `listen()` (o registro sobrevive ao `close()`). O reload
   * vale para conexões novas; sockets já abertos seguem com o handler anterior.
   */
  replaceBunWebSocket<Data>(handler: WebSocketHandler<Data>): void {
    if (this.#bunWebSocket === handler) return
    this.#bunWebSocket = handler as WebSocketHandler<unknown>
    this.#notify()
  }

  /** Remove o `websocket` registrado: o próximo `listen()` sobe sem ele (com o servidor no ar, o Bun mantém o atual). */
  clearBunWebSocket(): void {
    if (!this.#bunWebSocket) return
    this.#bunWebSocket = undefined
    this.#notify()
  }

  /** Avisa quando handlers mudam (usado pelos adapters para anexar o listener depois do `listen()`). */
  onChange(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  #notify(): void {
    for (const listener of [...this.#listeners]) listener()
  }
}
