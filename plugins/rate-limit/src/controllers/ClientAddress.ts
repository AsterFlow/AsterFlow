import { isIP } from 'node:net'
import type { ClientAddressOptions, RateLimitRequest } from '../types/rateLimit'

/**
 * Endereço do cliente usado como chave padrão.
 *
 * - Header de proxy só com `trustProxy`, e **somente** o configurado em
 *   `proxyHeader` (`x-forwarded-for` por padrão, ou `forwarded`, RFC 7239). O
 *   outro header é ignorado: um proxy que só escreve XFF repassa intacto um
 *   `Forwarded` enviado pelo cliente. `true` pega a entrada mais à esquerda
 *   (falsificável); um número `n` pega a entrada adicionada pelo n-ésimo proxy
 *   contando da direita.
 * - Header ausente ou entrada inválida: endereço do socket (`request.getIp()`,
 *   depois `raw.socket.remoteAddress` e por último `raw.ip`). É lido de forma
 *   preguiçosa pelos adapters: no Node ele some quando o cliente fecha o
 *   socket, por isso o `RateLimiter` resolve a chave antes de qualquer `await`.
 *
 * Objeto congelado (não classe só-estática): sem construtor implícito que nunca roda.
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
   * Valor `for=` escolhido no header `Forwarded` (sem aspas, colchetes e porta).
   * Tokenizado respeitando quoted-strings (RFC 7239 §4 / RFC 9110 §5.6.4): um
   * `,` ou `;` entre aspas (ex.: `proto="a,b"`) não cria um elemento a mais, o
   * que deslocaria a contagem de hops do `trustProxy: n`.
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
        // quoted-pair: `\x` vira `x`.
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

  /** Entrada escolhida no `X-Forwarded-For` (sem porta). */
  fromXForwardedFor(header: string | undefined, trustProxy: boolean | number): string | undefined {
    if (!header) return undefined
    return pick(header.split(',').map((entry) => stripPort(entry.trim())), trustProxy)
  },

  /**
   * Endereço do socket: `request.getIp()` do adapter (inclui o Bun, via
   * `server.requestIP`), senão o objeto bruto do runtime.
   */
  fromSocket(request: RateLimitRequest): string | undefined {
    return request.getIp() || ClientAddress.fromRaw(request.raw)
  },

  /**
   * O cliente já fechou a conexão? (`destroyed` do objeto bruto ou do socket,
   * Node/Express/Fastify). Nesse ponto `socket.remoteAddress` já é `undefined`.
   */
  isClosed(raw: unknown): boolean {
    if (typeof raw !== 'object' || raw === null) return false
    const { destroyed, socket } = raw as { destroyed?: unknown, socket?: { destroyed?: unknown } }
    return destroyed === true || socket?.destroyed === true
  },

  /**
   * Endereço no objeto bruto: `socket.remoteAddress` (Node/Express/Fastify)
   * antes de `ip`, que no Express/Fastify segue o `trust proxy` do próprio framework.
   */
  fromRaw(raw: unknown): string | undefined {
    if (typeof raw !== 'object' || raw === null) return undefined
    const { ip, socket } = raw as { ip?: unknown, socket?: { remoteAddress?: unknown } }
    const remote = socket?.remoteAddress
    if (typeof remote === 'string' && remote) return remote
    return typeof ip === 'string' && ip ? ip : undefined
  },

  /**
   * Valida e canoniza: `::ffff:a.b.c.d` (IPv4 mapeado) e `64:ff9b::a.b.c.d`
   * (NAT64, prefixo bem conhecido da RFC 6052) viram o IPv4 embutido, a zona
   * (`%eth0`) é removida e IPv6 é reduzido ao prefixo `/<ipv6Subnet>` (`false`
   * mantém o endereço inteiro). Retorna `undefined` para valores que não são IP.
   */
  normalize(ip: string | undefined, ipv6Subnet: number | false): string | undefined {
    if (!ip) return undefined
    const address = ip.split('%')[0] as string
    const version = isIP(address)
    if (version === 4) return address
    if (version !== 6) return undefined

    const groups = expand(address)
    // IPv4 mapeado (::ffff:0:0/96) ou NAT64 (64:ff9b::/96): um cliente IPv4 por chave, não um /56 por gateway.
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

// Auxiliares internos (não exportados).
/** `true` pega a primeira entrada; `n` pega `list[len - n]` (ou a primeira se a lista for menor). */
function pick(list: (string | undefined)[], trustProxy: boolean | number): string | undefined {
  const index = trustProxy === true ? 0 : Math.max(0, list.length - Number(trustProxy))
  return list[index]
}

/** `[v6]:porta` → `v6`; `v4:porta` → `v4`; demais valores passam intactos. */
function stripPort(value: string): string {
  if (value.startsWith('[')) {
    const end = value.indexOf(']')
    return value.slice(1, end === -1 ? undefined : end)
  }
  const colon = value.indexOf(':')
  return colon !== -1 && colon === value.lastIndexOf(':') ? value.slice(0, colon) : value
}

/** IPv6 válido (já checado por `isIP`) → 8 grupos de 16 bits. */
function expand(address: string): number[] {
  let text = address.toLowerCase()
  // Sufixo IPv4 embutido (`::1.2.3.4`) vira dois grupos hex.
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

/** 8 grupos → texto RFC 5952 (minúsculo, maior sequência de zeros vira `::`). */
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
