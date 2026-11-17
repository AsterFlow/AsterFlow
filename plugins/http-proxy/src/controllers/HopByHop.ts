/** Cabeçalhos hop-by-hop (RFC 9110 §7.6.1), nunca repassados por um proxy. */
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
  /** Classe só-estática; explícito para o JSC contar o construtor como coberto. */
  private constructor() {}
  /** Lista fixa (RFC 9110 §7.6.1). */
  static get HEADERS(): ReadonlySet<string> {
    return HEADERS
  }

  /** Remove (in place) `Connection`, os cabeçalhos que ele lista e os hop-by-hop fixos. */
  static strip(headers: Headers): Headers {
    const listed = headers.get('connection')?.split(',').map((name) => name.trim().toLowerCase()).filter(Boolean) ?? []
    for (const name of listed) headers.delete(name)
    for (const name of [...headers.keys()]) {
      if (HopByHop.HEADERS.has(name) || name.startsWith('proxy-')) headers.delete(name)
    }
    return headers
  }
}
