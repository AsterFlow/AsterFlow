import { isIP } from 'node:net'
import type { ClientAddressOptions } from '../types/clientAddress'
import type { RateLimitRequest } from '../types/rateLimit'

/**
 * Client address used as the default key.
 *
 * - Proxy header only with `trustProxy`, and **only** the one configured in
 *   `proxyHeader` (`x-forwarded-for` by default, or `forwarded`, RFC 7239). The
 *   other header is ignored: a proxy that only writes XFF passes a client-sent
 *   `Forwarded` through untouched. `true` takes the leftmost entry
 *   (forgeable); a number `n` takes the entry added by the n-th proxy
 *   counting from the right.
 * - Missing header or invalid entry: socket address (`request.getIp()`,
 *   then `raw.socket.remoteAddress` and finally `raw.ip`). It is read lazily
 *   by the adapters: on Node it disappears when the client closes the
 *   socket, which is why `RateLimiter` resolves the key before any `await`.
 *
 * Frozen object (not a static-only class): no implicit constructor that never runs.
 */
export const ClientAddress = Object.freeze({
  resolve(request: RateLimitRequest, options: ClientAddressOptions): string | undefined {
    const { trustProxy, ipv6Subnet, proxyHeader = 'x-forwarded-for' } = options
    if (trustProxy !== false && trustProxy !== 0) {
      const header = request.getHeaders()[proxyHeader]
      const forwarded = proxyHeader === 'forwarded'
        ? ClientAddress.fromForwarded(header, trustProxy)
        : ClientAddress.fromXForwardedFor(header, trustProxy)
      const address = ClientAddress.normalize(forwarded, ipv6Subnet)
      if (address) return address
    }
    return ClientAddress.normalize(ClientAddress.fromSocket(request), ipv6Subnet)
  },

  /**
   * `for=` value chosen in the `Forwarded` header (without quotes, brackets and port).
   * Tokenized honoring quoted-strings (RFC 7239 §4 / RFC 9110 §5.6.4): a
   * `,` or `;` inside quotes (e.g. `proto="a,b"`) does not create an extra element, which
   * would shift the hop count of `trustProxy: n`.
   */
  fromForwarded(header: string | undefined, trustProxy: boolean | number): string | undefined {
    if (!header) return undefined
    const list: (string | undefined)[] = []
    let address: string | undefined
    let name = ''
    let value = ''
    let inValue = false
    let quoted = false
    const endPair = () => {
      if (inValue && address === undefined && name.trim().toLowerCase() === 'for') address = stripPort(value.trim())
      name = ''
      value = ''
      inValue = false
    }

    for (let index = 0; index < header.length; index++) {
      const char = header[index] as string
      if (quoted) {
        // quoted-pair: `\x` becomes `x`.
        if (char === '\\') value += header[++index] ?? ''
        else if (char === '"') quoted = false
        else value += char
      } else if (inValue && char === '"') quoted = true
      else if (!inValue && char === '=') inValue = true
      else if (char === ';' || char === ',') {
        endPair()
        if (char === ',') {
          list.push(address)
          address = undefined
        }
      } else if (inValue) value += char
      else name += char
    }
    endPair()
    list.push(address)
    return pick(list, trustProxy)
  },

  /** Entry chosen in `X-Forwarded-For` (without the port). */
  fromXForwardedFor(header: string | undefined, trustProxy: boolean | number): string | undefined {
    if (!header) return undefined
    return pick(header.split(',').map((entry) => stripPort(entry.trim())), trustProxy)
  },

  /**
   * Socket address: the adapter `request.getIp()` (includes Bun, via
   * `server.requestIP`), otherwise the raw runtime object.
   */
  fromSocket(request: RateLimitRequest): string | undefined {
    return request.getIp() || ClientAddress.fromRaw(request.raw)
  },

  /**
   * Has the client already closed the connection? (`destroyed` of the raw object or of the socket,
   * Node/Express/Fastify). At that point `socket.remoteAddress` is already `undefined`.
   */
  isClosed(raw: unknown): boolean {
    if (typeof raw !== 'object' || raw === null) return false
    const { destroyed, socket } = raw as { destroyed?: unknown, socket?: { destroyed?: unknown } }
    return destroyed === true || socket?.destroyed === true
  },

  /**
   * Address on the raw object: `socket.remoteAddress` (Node/Express/Fastify)
   * before `ip`, which on Express/Fastify follows the framework's own `trust proxy`.
   */
  fromRaw(raw: unknown): string | undefined {
    if (typeof raw !== 'object' || raw === null) return undefined
    const { ip, socket } = raw as { ip?: unknown, socket?: { remoteAddress?: unknown } }
    const remote = socket?.remoteAddress
    if (typeof remote === 'string' && remote) return remote
    return typeof ip === 'string' && ip ? ip : undefined
  },

  /**
   * Validates and canonicalizes: `::ffff:a.b.c.d` (mapped IPv4) and `64:ff9b::a.b.c.d`
   * (NAT64, RFC 6052 well-known prefix) become the embedded IPv4, the zone
   * (`%eth0`) is removed and IPv6 is reduced to the `/<ipv6Subnet>` prefix (`false`
   * keeps the whole address). Returns `undefined` for values that are not IPs.
   */
  normalize(ip: string | undefined, ipv6Subnet: number | false): string | undefined {
    if (!ip) return undefined
    const address = ip.split('%')[0] as string
    const version = isIP(address)
    if (version === 4) return address
    if (version !== 6) return undefined

    const groups = expand(address)
    // Mapped IPv4 (::ffff:0:0/96) or NAT64 (64:ff9b::/96): one IPv4 client per key, not a /56 per gateway.
    const mapped = groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff
    const nat64 = groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((group) => group === 0)
    if (mapped || nat64) {
      return `${groups[6]! >> 8}.${groups[6]! & 0xff}.${groups[7]! >> 8}.${groups[7]! & 0xff}`
    }
    if (ipv6Subnet === false) return compress(groups)

    const masked = groups.map((group, index) => {
      const bits = Math.min(16, Math.max(0, ipv6Subnet - index * 16))
      return group & ((0xffff << (16 - bits)) & 0xffff)
    })
    return `${compress(masked)}/${ipv6Subnet}`
  }
})

// Internal helpers (not exported).
/** `true` takes the first entry; `n` takes `list[len - n]` (or the first if the list is shorter). */
function pick(list: (string | undefined)[], trustProxy: boolean | number): string | undefined {
  const index = trustProxy === true ? 0 : Math.max(0, list.length - Number(trustProxy))
  return list[index]
}

/** `[v6]:port` → `v6`; `v4:port` → `v4`; any other value is returned as is. */
function stripPort(value: string): string {
  if (value.startsWith('[')) {
    const end = value.indexOf(']')
    return value.slice(1, end === -1 ? undefined : end)
  }
  const colon = value.indexOf(':')
  return colon !== -1 && colon === value.lastIndexOf(':') ? value.slice(0, colon) : value
}

/** Valid IPv6 (already checked by `isIP`) → 8 groups of 16 bits. */
function expand(address: string): number[] {
  let text = address.toLowerCase()
  // Embedded IPv4 suffix (`::1.2.3.4`) becomes two hex groups.
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text)
  if (dotted) {
    const [a, b, c, d] = dotted.slice(1).map(Number) as [number, number, number, number]
    text = `${text.slice(0, dotted.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const [head, tail] = text.split('::') as [string, string | undefined]
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const middle = tail === undefined ? [] : Array<string>(8 - left.length - right.length).fill('0')
  return [...left, ...middle, ...right].map((group) => parseInt(group, 16))
}

/** 8 groups → RFC 5952 text (lowercase, the longest run of zeros becomes `::`). */
function compress(groups: number[]): string {
  let bestStart = -1
  let bestLength = 1
  for (let start = 0; start < groups.length;) {
    if (groups[start] !== 0) { start++; continue }
    let end = start
    while (groups[end] === 0) end++
    if (end - start > bestLength) [bestStart, bestLength] = [start, end - start]
    start = end
  }
  const hex = groups.map((group) => group.toString(16))
  if (bestStart === -1) return hex.join(':')
  return `${hex.slice(0, bestStart).join(':')}::${hex.slice(bestStart + bestLength).join(':')}`
}
