import type { Runtime } from '../packages/adapter/src/types/adapter'
import type { IncomingMessage } from 'http'
import { AsterRequest } from '../packages/request/src/index'
import type { BunSocketData } from '../plugins/websocket/src/controllers/WebSocketUpgrader'
import type { BunServerSocketLike } from '../plugins/websocket/src/controllers/WebSocketTransport'

/** Utilitários compartilhados pelos testes do plugin websocket. */
export class WebSocketTestHelpers {
  /**
   * Espera um estado sem evento próprio (ex.: o hub remover a conexão depois
   * do 'close' do servidor). Onde há evento/promise, os testes o aguardam direto.
   * O prazo fica abaixo dos 5s do bun test para a falha nomear a condição.
   */
  static async until(check: () => boolean, label = 'condition', timeoutMs = 4_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`until: ${label} not met in ${timeoutMs}ms`)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }

  /** `AsterRequest` real (raw `Request` do Bun) para testes unitários. */
  static request(pathname = '/', headers: Record<string, string> = {}): AsterRequest<Runtime.Bun> {
    return new AsterRequest<Runtime.Bun>(new globalThis.Request(`http://localhost${pathname}`, { headers }), {
      getBody: () => null,
      getHeaders: () => headers,
      getMethod: () => 'GET',
      getPathname: () => pathname
    })
  }

  /** `AsterRequest` de Node sobre um `IncomingMessage` (contexto de upgrade do Node). */
  static nodeRequest(raw: IncomingMessage, pathname: string, headers: Record<string, string>): AsterRequest<Runtime.Node> {
    return new AsterRequest<Runtime.Node>(raw, {
      getBody: () => null,
      getHeaders: () => headers,
      getMethod: () => 'GET',
      getPathname: () => pathname
    })
  }

  /** `ServerWebSocket` do Bun falso, tipado pela forma usada pelo plugin. */
  static bunSocket(data: BunSocketData, overrides: Partial<BunServerSocketLike<BunSocketData>> = {}): BunServerSocketLike<BunSocketData> {
    return { readyState: 1, data, getBufferedAmount: () => 0, send: () => 0, close() {}, terminate() {}, ...overrides }
  }
}
