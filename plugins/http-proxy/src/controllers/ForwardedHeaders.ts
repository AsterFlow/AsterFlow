/** Dados do cliente usados nos cabeçalhos de encaminhamento. */
export interface ForwardedInfo {
  ip: string | undefined
  proto: string
  host: string | undefined
}

const NAMES: readonly string[] = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port']

/** `X-Forwarded-*` (de facto) e `Forwarded` (RFC 7239). */
export class ForwardedHeaders {
  /** Classe só-estática; explícito para o JSC contar o construtor como coberto. */
  private constructor() {}

  /** Cabeçalhos de encaminhamento que um cliente não confiável pode forjar. */
  static get NAMES(): readonly string[] {
    return NAMES
  }

  /** Remove (in place) os cabeçalhos de encaminhamento recebidos (RFC 7239 §8.1). */
  static strip(headers: Headers): Headers {
    for (const name of ForwardedHeaders.NAMES) headers.delete(name)
    return headers
  }

  /** `X-Forwarded-For` acrescentado, `X-Forwarded-Proto/Host` do cliente. */
  static applyXForwarded(headers: Headers, info: ForwardedInfo): void {
    if (info.ip !== undefined) {
      const previous = headers.get('x-forwarded-for')
      headers.set('x-forwarded-for', previous ? `${previous}, ${info.ip}` : info.ip)
    }
    headers.set('x-forwarded-proto', info.proto)
    if (info.host !== undefined) headers.set('x-forwarded-host', info.host)
  }

  /** Acrescenta um elemento `for=;proto=;host=` ao `Forwarded` existente. */
  static applyForwarded(headers: Headers, info: ForwardedInfo): void {
    const pairs = [`for=${ForwardedHeaders.node(info.ip)}`, `proto=${info.proto}`]
    if (info.host !== undefined) pairs.push(`host=${ForwardedHeaders.quote(info.host)}`)
    const element = pairs.join(';')
    const previous = headers.get('forwarded')
    headers.set('forwarded', previous ? `${previous}, ${element}` : element)
  }

  /** Nó da RFC 7239 §6: IPv6 entre colchetes e aspas; desconhecido vira `unknown`. */
  static node(ip: string | undefined): string {
    if (ip === undefined || ip === '') return 'unknown'
    return ip.includes(':') ? `"[${ip}]"` : ip
  }

  /** `token` quando possível, senão `quoted-string` (RFC 9110 §5.6.2 token, §5.6.4 quoted-string). */
  static quote(value: string): string {
    if (/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(value)) return value
    return `"${value.replace(/(["\\])/g, '\\$1')}"`
  }
}
