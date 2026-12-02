/** Hop-by-hop headers (RFC 9110 §7.6.1), never forwarded by a proxy. */
const HEADERS: ReadonlySet<string> = new Set([
  'connection',
  'keep-alive',
  'proxy-connection',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade'
])

export class HopByHop {
  /** Static-only class; explicit so JSC counts the constructor as covered. */
  private constructor() {}
  /** Fixed list (RFC 9110 §7.6.1). */
  static get HEADERS(): ReadonlySet<string> {
    return HEADERS
  }

  /** `true` for a fixed hop-by-hop name or any `proxy-*` (lowercase `name`). */
  static isHopByHop(name: string): boolean {
    return HEADERS.has(name) || name.startsWith('proxy-')
  }

  /** Lowercase names listed in a `Connection` value (empty entries dropped). */
  static listed(connection: string | null | undefined): string[] {
    if (!connection) return []
    const names: string[] = []
    for (const part of connection.split(',')) {
      const name = part.trim().toLowerCase()
      if (name !== '') names.push(name)
    }
    return names
  }

  /** Removes (in place) `Connection`, the headers it lists and the fixed hop-by-hop headers. */
  static strip(headers: Headers): Headers {
    for (const name of HopByHop.listed(headers.get('connection'))) headers.delete(name)
    // Collected first: deleting while iterating a `Headers` skips entries.
    const doomed: string[] = []
    headers.forEach((_value, name) => {
      if (HopByHop.isHopByHop(name)) doomed.push(name)
    })
    for (const name of doomed) headers.delete(name)
    return headers
  }
}
