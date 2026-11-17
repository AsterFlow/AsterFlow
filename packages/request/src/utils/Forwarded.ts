/**
 * Leitura dos cabeçalhos de proxy usados por `AsterRequest.getOrigin()`:
 * `Forwarded` (RFC 7239, com quoted-string) e validação do `host[:port]`.
 */
export class ForwardedHeader {
  constructor() {}
  // Só para a cobertura de funções do JSC/bun (classe só com statics). Não remover (ver .handoff/core-fixes.md).
  static { void new ForwardedHeader() }

  /**
   * Pares `chave=valor` do primeiro elemento de `Forwarded` (chaves
   * minúsculas; a primeira ocorrência de cada chave vale). Respeita
   * quoted-strings (`host="a,b"`, `\"` escapado), então `,`/`;` dentro de
   * aspas não cortam o valor.
   */
  static first(header: string): Map<string, string> {
    const pairs = new Map<string, string>()
    const n = header.length
    let i = 0
    while (i < n) {
      while (i < n && (header[i] === ' ' || header[i] === '\t' || header[i] === ';')) i++
      if (i >= n || header[i] === ',') break
      let k = i
      while (k < n && header[k] !== '=' && header[k] !== ';' && header[k] !== ',') k++
      const key = header.slice(i, k).trim().toLowerCase()
      i = k
      if (header[k] !== '=') continue
      i++
      let value = ''
      if (header[i] === '"') {
        i++
        while (i < n && header[i] !== '"') {
          if (header[i] === '\\' && i + 1 < n) i++
          value += header[i]
          i++
        }
        i++
      } else {
        let end = i
        while (end < n && header[end] !== ';' && header[end] !== ',') end++
        value = header.slice(i, end).trim()
        i = end
      }
      if (key && !pairs.has(key)) pairs.set(key, value)
    }
    return pairs
  }

  /**
   * `true` para `host[:port]` aceitável numa origem: hostname/IPv4
   * (`[a-z0-9.-_]`), IPv6 entre colchetes, e porta opcional de até 5 dígitos.
   * Lista de permissão: aspas, `<`, espaços, controles, `@`, `/` etc. falham.
   */
  static isHost(host: string): boolean {
    return /^(?:[a-z0-9._-]+|\[[0-9a-f:.]+\])(?::\d{1,5})?$/i.test(host)
  }

  /** Primeiro valor de uma lista separada por vírgula (`X-Forwarded-*`), ou `undefined`. */
  static firstValue(value: string | undefined): string | undefined {
    return value?.split(',')[0]?.trim() || undefined
  }
}
