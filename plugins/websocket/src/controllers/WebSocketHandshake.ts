import type { WebSocketOriginPolicy, WebSocketRequest } from '../types/websocket'
import { WebSocketError } from './WebSocketError'
import type { WebSocketHandshakeInfo, WebSocketHandshakeInput } from '../types/websocketHandshake'

/** Header reading (single value or comma-separated list). */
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
 * Validation of the client handshake (RFC 6455 §4.2.1) and of the `Origin` policy (§10.2).
 * An object, not a static-only class: the implicit constructor of a class
 * never shows up as executed in Bun's function coverage.
 */
export const WebSocketHandshake = Object.freeze({
  VERSION: '13',

  /** Throws `WebSocketError` (400/426) when the request is not a valid WebSocket handshake. */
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

  /** `Sec-WebSocket-Key`: base64 of exactly 16 bytes. */
  isValidKey(key: string): boolean {
    return /^[A-Za-z0-9+/]{22}==$/.test(key) && Buffer.from(key, 'base64').length === 16
  },

  /**
   * Checks the `Origin` against the policy. Without `Origin`: `allowMissing` applies,
   * for any policy (the predicate only receives present origins). Without a
   * policy: same origin, comparing only the `Origin` host with `host` (the
   * scheme is not considered: behind a proxy pass the public host, see `trustProxy`).
   * `'null'` and invalid origins only pass if listed.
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
      // Normalizes the Host (lowercase, without the default port: `x:443` == `x` on https)
      const url = new URL(normalized)
      return url.host === new URL(`${url.protocol}//${host}`).host
    } catch {
      return false
    }
  },

  /** Lowercase `scheme://host[:port]` (without the default port); invalid entries are only trimmed. */
  normalizeOrigin(origin: string): string {
    try {
      const url = new URL(origin)
      return url.origin === 'null' ? origin.trim().toLowerCase() : url.origin
    } catch {
      return origin.trim().toLowerCase()
    }
  },

  /** First supported subprotocol (server order) among the requested ones; `undefined` if none. */
  selectProtocol(requested: Iterable<string>, supported: readonly string[] | undefined): string | undefined {
    const wanted = new Set(requested)
    return supported?.find((protocol) => wanted.has(protocol))
  },

  /** Host used in the same-origin check: `X-Forwarded-Host` (first value) with `trustProxy`, otherwise `Host`. */
  effectiveHost(headers: Record<string, string | string[] | undefined>, trustProxy: boolean): string | undefined {
    const forwarded = trustProxy ? HeaderValue.tokens(headers['x-forwarded-host'])[0] : undefined
    return forwarded ?? HeaderValue.first(headers.host)
  }
})
