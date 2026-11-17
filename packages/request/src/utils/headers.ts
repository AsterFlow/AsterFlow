import type { IncomingHttpHeaders } from 'http'

/** Normalização dos headers de um `IncomingMessage` (Node, Express, Fastify). */
export class HeaderMap {
  /** Headers do Node em `Record<string, string>`: arrays viram `a, b` e `undefined` some. */
  static flatten(headers: IncomingHttpHeaders): Record<string, string> {
    return Object.fromEntries(Object.entries(headers).flatMap(([key, value]) =>
      value === undefined ? [] : [[key.toLowerCase(), Array.isArray(value) ? value.join(', ') : value]]
    ))
  }

  /** `rawHeaders` do Node (`[n1, v1, n2, v2...]`) em pares `[nome minúsculo, valor]`, sem juntar duplicados. */
  static pairs(raw: readonly string[]): Array<[string, string]> {
    const pairs: Array<[string, string]> = []
    for (let i = 0; i + 1 < raw.length; i += 2) pairs.push([raw[i]!.toLowerCase(), raw[i + 1]!])
    return pairs
  }

  /**
   * Separa um `Cookie` que a Fetch API (Bun, `Request` web) juntou com `', '`
   * a partir de várias linhas. Heurística: corta em `', '` seguido de
   * `nome=`; um valor de cookie que contenha `', nome='` seria cortado errado
   * (raro, mas permitido pela RFC 6265bis). Sem como recuperar o original:
   * a junção acontece antes do AsterFlow ver o pedido.
   */
  static splitMergedCookie(value: string): string[] {
    return value.split(/, (?=[^\s;,=]+=)/)
  }
}
