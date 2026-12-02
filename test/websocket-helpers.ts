import type { Runtime } from '../packages/adapter/src/types/adapter'
import type { IncomingMessage } from 'http'
import { AsterRequest } from '../packages/request/src/index'
import type { BunSocketData } from '../plugins/websocket/src/types/websocketUpgrader'
import type { BunServerSocketLike } from '../plugins/websocket/src/types/websocketTransport'

/** Utilities shared by the websocket plugin tests. */
export class WebSocketTestHelpers {
  /**
   * Waits for a state that has no event of its own (e.g. the hub removing the connection
   * after the server's 'close'). Where there is an event/promise, the tests await it directly.
   * The deadline stays below bun test's 5s so the failure names the condition.
   */
  static async until(check: () => boolean, label = 'condition', timeoutMs = 4_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`until: ${label} not met in ${timeoutMs}ms`)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }

  /** Real `AsterRequest` (Bun raw `Request`) for unit tests. */
  static request(pathname = '/', headers: Record<string, string> = {}): AsterRequest<Runtime.Bun> {
    return new AsterRequest<Runtime.Bun>(new globalThis.Request(`http://localhost${pathname}`, { headers }), {
      getBody: () => null,
      getHeaders: () => headers,
      getMethod: () => 'GET',
      getPathname: () => pathname
    })
  }

  /** Node `AsterRequest` over an `IncomingMessage` (Node upgrade context). */
  static nodeRequest(raw: IncomingMessage, pathname: string, headers: Record<string, string>): AsterRequest<Runtime.Node> {
    return new AsterRequest<Runtime.Node>(raw, {
      getBody: () => null,
      getHeaders: () => headers,
      getMethod: () => 'GET',
      getPathname: () => pathname
    })
  }

  /** Fake Bun `ServerWebSocket`, typed by the shape the plugin uses. */
  static bunSocket(data: BunSocketData, overrides: Partial<BunServerSocketLike<BunSocketData>> = {}): BunServerSocketLike<BunSocketData> {
    return { readyState: 1, data, getBufferedAmount: () => 0, send: () => 0, close() {}, terminate() {}, ...overrides }
  }
}
