import type { ProxyRequest } from '../types/proxy'

/** Motivo do abort quando o cliente desconecta (não é falha do upstream: sem 502, log em debug). */
export class ClientAbort extends Error {
  constructor() {
    super('Client disconnected')
    this.name = 'ClientAbort'
  }
}

/**
 * Lê do objeto cru do adapter o que o `AsterRequest` ainda não expõe:
 * protocolo e host vistos pelo cliente. `Request` da Fetch API (Bun) usa
 * `url`; `IncomingMessage` (Node/Express) e `request.raw` (Fastify) usam
 * `socket.encrypted`. A desconexão vem de `request.signal` (core).
 */
export class ClientConnection {
  constructor(readonly request: ProxyRequest) {}

  private get fetchRequest(): globalThis.Request | undefined {
    const raw: unknown = this.request.raw
    return raw instanceof globalThis.Request ? raw : undefined
  }

  /** `https` ou `http`, como o cliente se conectou. */
  get protocol(): 'http' | 'https' {
    const fetchRequest = this.fetchRequest
    if (fetchRequest) return new URL(fetchRequest.url).protocol === 'https:' ? 'https' : 'http'
    const raw = this.request.raw as { socket?: { encrypted?: boolean }, raw?: { socket?: { encrypted?: boolean } } } | undefined
    return (raw?.socket ?? raw?.raw?.socket)?.encrypted ? 'https' : 'http'
  }

  /** Host visto pelo cliente (`Host`, senão o da URL do `Request`). */
  get host(): string | undefined {
    const header = this.request.getHeaders().host
    if (header) return header
    const fetchRequest = this.fetchRequest
    return fetchRequest ? new URL(fetchRequest.url).host : undefined
  }
}
