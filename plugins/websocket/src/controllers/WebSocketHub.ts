import type { WebSocketOutgoing } from '../types/websocket'
import { WebSocketConnection } from './WebSocketConnection'
import { WebSocketCloseCode, WebSocketMessage } from './WebSocketMessage'
import type { AnyWebSocketConnection } from '../types/websocketHub'

/**
 * Keys of the hub runtime operations (`add`/`remove`/`join`/`leave`).
 * They stay out of the public API: only `WebSocketConnection` uses them, keeping the
 * connection <-> room association in a single place (the hub).
 */
const HUB_ADD: unique symbol = Symbol('WebSocketHub.add')
const HUB_REMOVE: unique symbol = Symbol('WebSocketHub.remove')
const HUB_JOIN: unique symbol = Symbol('WebSocketHub.join')
const HUB_LEAVE: unique symbol = Symbol('WebSocketHub.leave')

export const HubInternal = Object.freeze({ add: HUB_ADD, remove: HUB_REMOVE, join: HUB_JOIN, leave: HUB_LEAVE } as const)

const EMPTY_MEMBERS: ReadonlySet<AnyWebSocketConnection> = Object.freeze(new Set<AnyWebSocketConnection>())
const EMPTY_ROOMS: ReadonlySet<string> = Object.freeze(new Set<string>())

/** A hub room (`hub.room('lobby')`): a light view, without its own state. */
export class WebSocketRoom {
  constructor(private readonly hub: WebSocketHub, readonly name: string) {}

  get size(): number { return this.hub.members(this.name).size }

  /** Sends to every open member (except `except`); returns how many received it. */
  send(data: WebSocketOutgoing, options: { except?: AnyWebSocketConnection } = {}): number {
    return WebSocketHub.deliver(this.hub.members(this.name), data, options.except)
  }
}

/** Registry of connections and rooms of an app (`app.websocket`). */
export class WebSocketHub {
  static readonly #hubs = new WeakMap<object, WebSocketHub>()

  readonly #connections = new Set<AnyWebSocketConnection>()
  readonly #rooms = new Map<string, Set<AnyWebSocketConnection>>()
  readonly #memberships = new Map<AnyWebSocketConnection, Set<string>>()

  // Explicit constructor: the implicit one never shows up as executed in Bun's function coverage
  constructor() {}

  /** Hub of the app (created on first access; one per app). */
  static for(app: object): WebSocketHub {
    let hub = WebSocketHub.#hubs.get(app)
    if (!hub) WebSocketHub.#hubs.set(app, hub = new WebSocketHub())
    return hub
  }

  /** Sends the same data (serialized once) to each open connection. */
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

  /** Names of the rooms with members. */
  rooms(): IterableIterator<string> {
    return this.#rooms.keys()
  }

  /** Members of a room (empty if it does not exist). */
  members(room: string): ReadonlySet<AnyWebSocketConnection> {
    return this.#rooms.get(room) ?? EMPTY_MEMBERS
  }

  /** Rooms of a connection. */
  roomsOf(conn: AnyWebSocketConnection): ReadonlySet<string> {
    return this.#memberships.get(conn) ?? EMPTY_ROOMS
  }

  /** View of a room: `hub.room('lobby').send(...)`. */
  room(name: string): WebSocketRoom {
    return new WebSocketRoom(this, name)
  }

  broadcast(data: WebSocketOutgoing, options: { except?: AnyWebSocketConnection } = {}): number {
    return WebSocketHub.deliver(this.#connections, data, options.except)
  }

  /**
   * Closes every connection (default 1001) and waits for the closing handshake
   * for up to `timeoutMs`; the ones that do not close are dropped. The timer does not keep the process alive.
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

  /** Runtime: connection opened. */
  [HubInternal.add](conn: AnyWebSocketConnection): void {
    this.#connections.add(conn)
  }

  /** Runtime: connection closed (leaves every room). */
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

  /** Empty rooms and associations are removed. */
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
