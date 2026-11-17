/**
 * Parser do header `Cookie` (RFC 6265 §5.4 / 6265bis §4.2.1).
 *
 * - Aceita string ou lista de headers (juntada com `; `).
 * - Separa só em `;`; cada par quebra no primeiro `=` (segmento sem `=` é ignorado).
 * - Remove SP/HTAB das pontas do nome e do valor; nome vazio é ignorado.
 * - Nome duplicado: o primeiro vence. Um par de aspas envolvendo o valor é removido
 *   (`cookie-value = DQUOTE *cookie-octet DQUOTE`, como jshttp/cookie e Go net/http).
 * - Só decodifica valores com `%`; `%` malformado mantém o valor cru (sem lançar).
 * - Resultado sem prototype (`__proto__`/`constructor` viram chaves próprias comuns)
 *   e congelado: quem recebe o objeto não altera o que outros leitores veem.
 *
 * Limitação: Fetch `Headers` (Bun) juntam headers `Cookie` duplicados com `, `,
 * que não dá para separar com segurança; o Node junta com `; ` (suportado).
 */
export class CookieParser {
  static parse(header: string | readonly string[] | undefined | null): Readonly<Record<string, string>> {
    const cookies: Record<string, string> = Object.create(null)
    if (!header) return Object.freeze(cookies)

    // Lista (headers crus do Node/HTTP2): mesma junção do Node, com `; `.
    for (const segment of (typeof header === 'string' ? header : header.join('; ')).split(';')) {
      const eq = segment.indexOf('=')
      if (eq === -1) continue
      const name = CookieParser.#trim(segment.slice(0, eq))
      if (name === '' || name in cookies) continue
      cookies[name] = CookieParser.decode(CookieParser.#unquote(CookieParser.#trim(segment.slice(eq + 1))))
    }
    return Object.freeze(cookies)
  }

  /** `decodeURIComponent` só quando há `%`; em `URIError` devolve a entrada. */
  static decode(value: string): string {
    if (!value.includes('%')) return value
    try {
      return decodeURIComponent(value)
    } catch {
      return value
    }
  }

  static #unquote(value: string): string {
    return value.length >= 2 && value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value
  }

  static #trim(value: string): string {
    return value.replace(/^[ \t]+|[ \t]+$/g, '')
  }
}
