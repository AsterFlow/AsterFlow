import type { Encoding } from '../types/compression'

const QVALUE = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/

/** Parsing e negociação de `Accept-Encoding` (RFC 9110 §12.5.3). */
export class AcceptEncoding {
  /** Limites por request: headers gigantes não custam O(n) alocações (browsers mandam < 100 bytes). */
  static readonly MAX_LENGTH = 1024
  static readonly MAX_MEMBERS = 32

  /**
   * Coding (minúsculo; `x-gzip` vira `gzip`) → q. Membros com q inválido
   * (`q=abc`, `q=2`) são descartados. Repetições: vale o maior q. Só os
   * primeiros `MAX_LENGTH` caracteres / `MAX_MEMBERS` membros são lidos.
   */
  static parse(header: string): Map<string, number> {
    const result = new Map<string, number>()
    for (const member of AcceptEncoding.bound(header).split(',', AcceptEncoding.MAX_MEMBERS)) {
      const [rawName, ...params] = member.split(';')
      let name = rawName!.trim().toLowerCase()
      if (!name) continue
      if (name === 'x-gzip') name = 'gzip'

      let q = 1
      let valid = true
      for (const param of params) {
        const [key, value = ''] = param.split('=').map((part) => part.trim())
        if (key!.toLowerCase() !== 'q') continue
        if (!QVALUE.test(value)) valid = false
        else q = Number(value)
      }
      if (!valid) continue
      result.set(name, Math.max(q, result.get(name) ?? 0))
    }
    return result
  }

  /** Corta em `MAX_LENGTH` descartando o membro parcial (`br;q=0` cortado viraria `br` com q=1). */
  private static bound(header: string): string {
    if (header.length <= AcceptEncoding.MAX_LENGTH) return header
    const cut = header.slice(0, AcceptEncoding.MAX_LENGTH)
    return header[AcceptEncoding.MAX_LENGTH] === ',' ? cut : cut.slice(0, Math.max(cut.lastIndexOf(','), 0))
  }

  /**
   * Melhor coding de `available` (ordem = preferência do servidor), `'identity'`
   * para mandar sem coding, ou `null` quando nem `identity` é aceitável (o
   * chamador ainda deve mandar sem coding; não há 406 aqui). Sem header:
   * `identity`, como compression/@fastify/compress/Hono.
   */
  static negotiate(header: string | undefined, available: readonly Encoding[]): Encoding | 'identity' | null {
    if (header === undefined) return 'identity'
    const accepted = AcceptEncoding.parse(header)
    const star = accepted.get('*')

    let best: Encoding | undefined
    let bestQ = 0
    for (const encoding of available) {
      const q = accepted.get(encoding) ?? star ?? 0
      if (q > bestQ) {
        best = encoding
        bestQ = q
      }
    }

    // `identity` só disputa com as codings quando listado; sem entrada, vale "aceitável".
    const identity = accepted.get('identity')
    if (best && (identity === undefined || bestQ >= identity)) return best
    const identityQ = identity ?? (star === 0 ? 0 : 1)
    return identityQ > 0 ? 'identity' : null
  }
}
