import type { WebSocketOutgoing } from '../types/websocket'
import { WebSocketConnection } from './WebSocketConnection'
import { WebSocketCloseCode, WebSocketMessage } from './WebSocketMessage'

/** Qualquer conexão do hub (params e data apagados). */
export type AnyWebSocketConnection = WebSocketConnection<Record<string, unknown>, object>

/**
 * Chaves das operações de runtime do hub (`add`/`remove`/`join`/`leave`).
 * Ficam fora da API pública: só `WebSocketConnection` as usa, mantendo a
 * associação conexão <-> sala num único lugar (o hub).
 */
const HUB_ADD: unique symbol = Symbol('WebSocketHub.add')
const HUB_REMOVE: unique symbol = Symbol('WebSocketHub.remove')
const HUB_JOIN: unique symbol = Symbol('WebSocketHub.join')
const HUB_LEAVE: unique symbol = Symbol('WebSocketHub.leave')

export const HubInternal = Object.freeze({ add: HUB_ADD, remove: HUB_REMOVE, join: HUB_JOIN, leave: HUB_LEAVE } as const)

const EMPTY_MEMBERS: ReadonlySet<AnyWebSocketConnection> = Object.freeze(new Set<AnyWebSocketConnection>())
const EMPTY_ROOMS: ReadonlySet<string> = Object.freeze(new Set<string>())

/** Uma sala do hub (`hub.room('lobby')`): visão leve, sem estado próprio. */
export class WebSocketRoom {
  constructor(private readonly hub: WebSocketHub, readonly name: string) {}

  get size(): number { return this.hub.members(this.name).size }

  /** Envia a todos os membros abertos (menos `except`); devolve quantos receberam. */
  send(data: WebSocketOutgoing, options: { except?: AnyWebSocketConnection } = {}): number {
    return WebSocketHub.deliver(this.hub.members(this.name), data, options.except)
  }
}

/** Registro de conexões e salas de um app (`app.websocket`). */
export class WebSocketHub {
  static readonly #hubs = new WeakMap<object, WebSocketHub>()

  readonly #connections = new Set<AnyWebSocketConnection>()
  readonly #rooms = new Map<string, Set<AnyWebSocketConnection>>()
  readonly #memberships = new Map<AnyWebSocketConnection, Set<string>>()

  // Construtor explícito: o implícito nunca aparece como executado no coverage de funções do Bun
  constructor() {}

  /** Hub do app (criado no primeiro acesso; um por app). */
  static for(app: object): WebSocketHub {
    let hub = WebSocketHub.#hubs.get(app)
    if (!hub) WebSocketHub.#hubs.set(app, hub = new WebSocketHub())
    return hub
  }

  /** Envia o mesmo dado (serializado uma vez) a cada conexão aberta. */
  static deliver(targets: Iterable<AnyWebSocketConnection>, data: WebSocketOutgoing, except?: AnyWebSocketConnection): number {
    const payload = WebSocketMessage.serialize(data)
    let count = 0
    for (const conn of targets) {
      if (conn === except) continue
      const status = conn.send(payload)
      if (status === 'sent' || status === 'queued') count++
    }
    return count
  }

  get size(): number { return this.#connections.size }

  connections(): IterableIterator<AnyWebSocketConnection> {
    return this.#connections.values()
  }

  /** Nomes das salas com membros. */
  rooms(): IterableIterator<string> {
    return this.#rooms.keys()
  }

  /** Membros de uma sala (vazio se ela não existe). */
  members(room: string): ReadonlySet<AnyWebSocketConnection> {
    return this.#rooms.get(room) ?? EMPTY_MEMBERS
  }

  /** Salas de uma conexão. */
  roomsOf(conn: AnyWebSocketConnection): ReadonlySet<string> {
    return this.#memberships.get(conn) ?? EMPTY_ROOMS
  }

  /** Visão de uma sala: `hub.room('lobby').send(...)`. */
  room(name: string): WebSocketRoom {
    return new WebSocketRoom(this, name)
  }

  broadcast(data: WebSocketOutgoing, options: { except?: AnyWebSocketConnection } = {}): number {
    return WebSocketHub.deliver(this.#connections, data, options.except)
  }

  /**
   * Fecha todas as conexões (padrão 1001) e espera o handshake de fechamento
   * por até `timeoutMs`; as que não fecharem são derrubadas. O timer não segura o processo.
   */
  async closeAll(code: number = WebSocketCloseCode.GOING_AWAY, reason = 'Server shutting down', timeoutMs = 5_000): Promise<void> {
    const pending = [...this.#connections]
    if (pending.length === 0) return
    for (const conn of pending) conn.close(code, reason)

    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs)
      timer.unref?.()
    })
    await Promise.race([Promise.all(pending.map((conn) => conn.closed)), timeout])
    clearTimeout(timer)

    for (const conn of pending) {
      if (conn.readyState === WebSocketConnection.CLOSED) continue
      conn.terminate()
      conn.handleClose(1006, 'Close timeout')
    }
  }

  /** Runtime: conexão aberta. */
  [HubInternal.add](conn: AnyWebSocketConnection): void {
    this.#connections.add(conn)
  }

  /** Runtime: conexão fechada (sai de todas as salas). */
  [HubInternal.remove](conn: AnyWebSocketConnection): void {
    for (const room of [...this.roomsOf(conn)]) this[HubInternal.leave](conn, room)
    this.#connections.delete(conn)
  }

  [HubInternal.join](conn: AnyWebSocketConnection, room: string): void {
    let members = this.#rooms.get(room)
    if (!members) this.#rooms.set(room, members = new Set())
    members.add(conn)
    let rooms = this.#memberships.get(conn)
    if (!rooms) this.#memberships.set(conn, rooms = new Set())
    rooms.add(room)
  }

  /** Salas e associações vazias são removidas. */
  [HubInternal.leave](conn: AnyWebSocketConnection, room: string): void {
    const members = this.#rooms.get(room)
    if (!members) return
    members.delete(conn)
    if (members.size === 0) this.#rooms.delete(room)
    const rooms = this.#memberships.get(conn)
    rooms?.delete(room)
    if (rooms?.size === 0) this.#memberships.delete(conn)
  }
}
