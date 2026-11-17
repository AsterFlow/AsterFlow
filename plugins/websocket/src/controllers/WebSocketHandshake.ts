import type { WebSocketOriginPolicy, WebSocketRequest } from '../types/websocket'
import { WebSocketError } from './WebSocketError'

/** Dados de um handshake válido. */
export interface WebSocketHandshakeInfo {
  key: string
  /** Subprotocolos pedidos pelo cliente, na ordem do cabeçalho. */
  protocols: string[]
}

/** Visão mínima do pedido usada na validação (cabeçalhos em minúsculas). */
export interface WebSocketHandshakeInput {
  method: string
  headers: Record<string, string | string[] | undefined>
  /** `IncomingMessage.httpVersion` no Node; ausente no Bun (sempre HTTP/1.1). */
  httpVersion?: string
}

/** Leitura de cabeçalhos (valor único ou lista separada por vírgulas). */
export const HeaderValue = Object.freeze({
  first(value: string | string[] | undefined): string | undefined {
    return Array.isArray(value) ? value[0] : value
  },

  tokens(value: string | string[] | undefined): string[] {
    return [value ?? []].flat().flatMap((part) => part.split(',')).map((token) => token.trim()).filter(Boolean)
  },

  hasToken(value: string | string[] | undefined, token: string): boolean {
    return HeaderValue.tokens(value).some((part) => part.toLowerCase() === token)
  }
})

/**
 * Validação do handshake do cliente (RFC 6455 §4.2.1) e da política de `Origin` (§10.2).
 * Objeto, não classe só de estáticos: o construtor implícito de uma classe
 * nunca aparece como executado no coverage de funções do Bun.
 */
export const WebSocketHandshake = Object.freeze({
  VERSION: '13',

  /** Lança `WebSocketError` (400/426) quando o pedido não é um handshake WebSocket válido. */
  validate({ method, headers, httpVersion }: WebSocketHandshakeInput): WebSocketHandshakeInfo {
    if (method.toUpperCase() !== 'GET') throw new WebSocketError(400, 'WS_INVALID_METHOD', 'The WebSocket handshake must be a GET request')
    if (httpVersion !== undefined && !/^(1\.[1-9]|[2-9])/.test(httpVersion)) {
      throw new WebSocketError(400, 'WS_INVALID_HTTP_VERSION', 'The WebSocket handshake requires HTTP/1.1 or newer')
    }
    if (!HeaderValue.hasToken(headers.upgrade, 'websocket')) {
      throw new WebSocketError(426, 'WS_UPGRADE_REQUIRED', 'Expected "Upgrade: websocket"', { Upgrade: 'websocket', 'Sec-WebSocket-Version': WebSocketHandshake.VERSION })
    }
    if (!HeaderValue.hasToken(headers.connection, 'upgrade')) {
      throw new WebSocketError(400, 'WS_INVALID_CONNECTION', 'Expected "Connection: Upgrade"')
    }
    if (HeaderValue.first(headers['sec-websocket-version'])?.trim() !== WebSocketHandshake.VERSION) {
      throw new WebSocketError(426, 'WS_UNSUPPORTED_VERSION', 'Unsupported WebSocket version; only 13 is supported', { 'Sec-WebSocket-Version': WebSocketHandshake.VERSION })
    }
    const key = HeaderValue.first(headers['sec-websocket-key'])?.trim() ?? ''
    if (!WebSocketHandshake.isValidKey(key)) throw new WebSocketError(400, 'WS_INVALID_KEY', 'Invalid Sec-WebSocket-Key')

    return { key, protocols: HeaderValue.tokens(headers['sec-websocket-protocol']) }
  },

  /** `Sec-WebSocket-Key`: base64 de exatamente 16 bytes. */
  isValidKey(key: string): boolean {
    return /^[A-Za-z0-9+/]{22}==$/.test(key) && Buffer.from(key, 'base64').length === 16
  },

  /**
   * Confere o `Origin` contra a política. Sem `Origin`: vale `allowMissing`,
   * para qualquer política (o predicado só recebe origens presentes). Sem
   * política: mesma origem, comparando só o host do `Origin` com `host` (o
   * esquema não entra: atrás de proxy passe o host público, ver `trustProxy`).
   * `'null'` e origens inválidas só passam se listadas.
   */
  checkOrigin(
    origin: string | undefined,
    policy: WebSocketOriginPolicy | undefined,
    { host, request, allowMissing = true }: { host?: string, request?: WebSocketRequest, allowMissing?: boolean } = {}
  ): boolean {
    if (origin === undefined || origin === '') return allowMissing
    if (typeof policy === 'function') return policy(origin, request)
    const normalized = WebSocketHandshake.normalizeOrigin(origin)
    if (policy) return policy.some((allowed) => WebSocketHandshake.normalizeOrigin(allowed) === normalized)
    if (normalized === 'null' || !host) return false
    try {
      // Normaliza o Host (minúsculas, sem porta padrão: `x:443` == `x` em https)
      const url = new URL(normalized)
      return url.host === new URL(`${url.protocol}//${host}`).host
    } catch {
      return false
    }
  },

  /** `scheme://host[:port]` em minúsculas (sem porta padrão); entradas inválidas só são aparadas. */
  normalizeOrigin(origin: string): string {
    try {
      const url = new URL(origin)
      return url.origin === 'null' ? origin.trim().toLowerCase() : url.origin
    } catch {
      return origin.trim().toLowerCase()
    }
  },

  /** Primeiro subprotocolo suportado (ordem do servidor) entre os pedidos; `undefined` se nenhum. */
  selectProtocol(requested: Iterable<string>, supported: readonly string[] | undefined): string | undefined {
    const wanted = new Set(requested)
    return supported?.find((protocol) => wanted.has(protocol))
  },

  /** Host usado na checagem de mesma origem: `X-Forwarded-Host` (primeiro valor) com `trustProxy`, senão `Host`. */
  effectiveHost(headers: Record<string, string | string[] | undefined>, trustProxy: boolean): string | undefined {
    const forwarded = trustProxy ? HeaderValue.tokens(headers['x-forwarded-host'])[0] : undefined
    return forwarded ?? HeaderValue.first(headers.host)
  }
})
