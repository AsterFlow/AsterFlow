import parseForwarded from 'forwarded-parse'
import ipaddr from 'ipaddr.js'
import proxyAddr from 'proxy-addr'
import type { ClientAddressOptions } from '../types/clientAddress'
import type { RateLimitRequest } from '../types/rateLimit'

/**
 * Client address used as the default key.
 *
 * - With `trustProxy`, only the header in `proxyHeader` is read (`x-forwarded-for` by default,
 *   or `forwarded`, RFC 7239, parsed by `forwarded-parse`). The hop is chosen by `proxy-addr`:
 *   `true` trusts every hop (leftmost entry, forgeable), `n` trusts `n` proxies, and a
 *   subnet list (`'loopback'`, `'10.0.0.0/8'`...) trusts the hops inside it.
 * - Missing or invalid header: socket address (`request.getIp()`, then `raw.socket.remoteAddress`).
 *   On Node it disappears when the client closes the socket, which is why `RateLimiter`
 *   resolves the key before any `await`.
 * - IPv6 is reduced to `/<ipv6Subnet>` with `ipaddr.js`; mapped IPv4 and NAT64 become the IPv4.
 */
export const ClientAddress = Object.freeze({
  resolve(request: RateLimitRequest, options: ClientAddressOptions): string | undefined {
    const { trustProxy, ipv6Subnet, proxyHeader = 'x-forwarded-for' } = options
    const socket = ClientAddress.fromSocket(request)
    if (trustProxy === false || trustProxy === 0) return ClientAddress.normalize(socket, ipv6Subnet)
    const header = request.getHeaders()[proxyHeader]
    const forwarded = proxyHeader === 'forwarded' ? fors(header) : header?.split(',').map((entry) => strip(entry.trim())).join(',')
    if (!forwarded || !socket) return ClientAddress.normalize(socket, ipv6Subnet)
    const trust = trustProxy === true ? () => true : (_address: string, hop: number) => hop < trustProxy
    try {
      const chosen = proxyAddr({ headers: { 'x-forwarded-for': forwarded }, connection: { remoteAddress: socket } } as never, trust)
      return ClientAddress.normalize(chosen, ipv6Subnet) ?? ClientAddress.normalize(socket, ipv6Subnet)
    } catch {
      // An invalid entry in the chain: the proxy header cannot be trusted.
      return ClientAddress.normalize(socket, ipv6Subnet)
    }
  },

  /** Socket address: the adapter `request.getIp()` (Bun included), otherwise the raw runtime object. */
  fromSocket(request: RateLimitRequest): string | undefined {
    return request.getIp() || ClientAddress.fromRaw(request.raw)
  },

  /** Has the client already closed the connection? At that point `socket.remoteAddress` is `undefined` (Node). */
  isClosed(raw: unknown): boolean {
    if (typeof raw !== 'object' || raw === null) return false
    const { destroyed, socket } = raw as { destroyed?: unknown, socket?: { destroyed?: unknown } }
    return destroyed === true || socket?.destroyed === true
  },

  /** `socket.remoteAddress` of the raw object (Node). */
  fromRaw(raw: unknown): string | undefined {
    if (typeof raw !== 'object' || raw === null) return undefined
    const remote = (raw as { socket?: { remoteAddress?: unknown } }).socket?.remoteAddress
    return typeof remote === 'string' && remote ? remote : undefined
  },

  /**
   * Validates and canonicalizes with `ipaddr.js`: mapped IPv4 and NAT64 (`64:ff9b::/96`) become the
   * IPv4, the zone is removed and IPv6 is reduced to `/<ipv6Subnet>` (`false` keeps the address).
   * `undefined` for values that are not IPs.
   */
  normalize(ip: string | undefined, ipv6Subnet: number | false): string | undefined {
    const address = ip?.split('%')[0]
    if (!address || !ipaddr.isValid(address)) return undefined
    const parsed = ipaddr.process(address)
    if (parsed.kind() === 'ipv4') return ipaddr.IPv4.isValidFourPartDecimal(address) || address.includes(':') ? parsed.toString() : undefined
    const v6 = parsed as ipaddr.IPv6
    if (v6.match(NAT64)) return ipaddr.fromByteArray(v6.toByteArray().slice(12)).toString()
    if (ipv6Subnet === false) return v6.toRFC5952String()
    return `${ipaddr.IPv6.networkAddressFromCIDR(`${v6.toString()}/${ipv6Subnet}`).toRFC5952String()}/${ipv6Subnet}`
  }
})

/** RFC 6052 well-known NAT64 prefix. */
const NAT64: [ipaddr.IPv6, number] = [ipaddr.IPv6.parse('64:ff9b::'), 96]

/** `for=` values of a `Forwarded` header as an X-Forwarded-For list (ports and brackets removed). */
function fors(header: string | undefined): string | undefined {
  if (!header) return undefined
  try {
    return parseForwarded(header).map((element) => strip(element.for ?? '')).join(',')
  } catch {
    return undefined
  }
}

/** `[v6]:port` → `v6`; `v4:port` → `v4`. */
function strip(value: string): string {
  if (value.startsWith('[')) return value.slice(1, value.indexOf(']') >>> 0)
  const colon = value.indexOf(':')
  return colon !== -1 && colon === value.lastIndexOf(':') ? value.slice(0, colon) : value
}
