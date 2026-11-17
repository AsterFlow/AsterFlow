import { JWTErrorCodes } from '../types/jwt'
import { JWTError } from './JWTError'

/**
 * Construtor de desafios `WWW-Authenticate` para qualquer esquema (RFC 9110 §11.6.1):
 * `<scheme> k="v", ...`, com todo valor em quoted-string escapada (RFC 9110 §5.6.4).
 */
export class AuthChallenge {
  /** `token = 1*tchar` (RFC 9110 §5.6.2). */
  static readonly TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

  /** `token68` (RFC 9110 §11.2). */
  static readonly TOKEN68 = /^[A-Za-z0-9\-._~+/]+=*$/

  /** Tamanho máximo de um header `Authorization` aceito por `parse()` (evita trabalho com headers enormes). */
  static readonly MAX_LENGTH = 8192

  /** Separador esquema/credencial: só SP (RFC 9110 §11.4, `1*SP`); TAB é malformado. */
  static readonly SEPARATOR = /^ +(\S+)$/

  /** Fim do esquema: fim da string ou qualquer espaço (TAB etc. viram `INVALID_REQUEST` no `SEPARATOR`). */
  static readonly BOUNDARY = /^(?:$|\s)/

  /** Valida o esquema (`token`, RFC 9110 §5.6.2); inválido lança `TypeError`. */
  static #scheme(scheme: string): string {
    if (!AuthChallenge.TOKEN.test(scheme)) throw new TypeError(`Invalid auth scheme: ${JSON.stringify(scheme)}`)
    return scheme
  }

  /**
   * Credencial `<scheme> 1*SP token68` de um header `Authorization` (RFC 9110 §11.4, RFC 6750 §2.1).
   * `undefined` quando ausente ou de outro esquema (comparação sem caixa, RFC 9110 §11.1).
   * Do esquema pedido mas malformado (vazio, TAB, espaço interno, lista unida por vírgula, CR/LF,
   * acima de `MAX_LENGTH`) lança `JWTError` `INVALID_REQUEST`; esquema inválido lança `TypeError`.
   */
  static parse(scheme: string, value: string | undefined): string | undefined {
    AuthChallenge.#scheme(scheme)
    if (value === undefined) return undefined
    const head = value.slice(0, scheme.length)
    // Comparação sem caixa só em ASCII (RFC 9110 §11.1): `TOKEN` barra U+212A e afins antes do toLowerCase.
    if (!AuthChallenge.TOKEN.test(head) || head.toLowerCase() !== scheme.toLowerCase()) return undefined
    if (!AuthChallenge.BOUNDARY.test(value.slice(scheme.length))) return undefined

    const match = value.length <= AuthChallenge.MAX_LENGTH ? AuthChallenge.SEPARATOR.exec(value.slice(scheme.length)) : null
    if (!match || !AuthChallenge.TOKEN68.test(match[1]!)) {
      throw new JWTError(`Malformed ${scheme} credentials`, JWTErrorCodes.INVALID_REQUEST)
    }
    return match[1]!
  }

  /**
   * Conteúdo de uma quoted-string: remove controles exceto HTAB (qdtext permite HTAB,
   * RFC 9110 §5.6.4; CR/LF/NUL removidos evitam header injection) e escapa `\` e `"`.
   * `String()` é guarda deliberada para chamadores JS que passem não-strings.
   */
  static quote(value: string): string {
    // eslint-disable-next-line no-control-regex
    return String(value).replace(/[\x00-\x08\x0a-\x1f\x7f]/g, '').replace(/[\\"]/g, '\\$&')
  }

  /** Desafio na forma `<scheme> <token68>` (ex.: `Negotiate abc==`); valor fora de token68 lança `TypeError`. */
  static token68(scheme: string, value: string): string {
    AuthChallenge.#scheme(scheme)
    if (!AuthChallenge.TOKEN68.test(value)) throw new TypeError(`Invalid token68: ${JSON.stringify(value)}`)
    return `${scheme} ${value}`
  }

  /**
   * Desafio seguro para header: não vazio/só espaços e sem controles exceto HTAB
   * (field-value, RFC 9110 §5.5; mesmos caracteres que `quote()` remove e que o Node rejeita).
   */
  static isSafe(value: string): boolean {
    // eslint-disable-next-line no-control-regex
    return value.trim() !== '' && !/[\x00-\x08\x0a-\x1f\x7f]/.test(value)
  }

  /**
   * Monta o desafio na ordem de inserção dos parâmetros; valores `undefined` são omitidos.
   * Esquema ou nome de parâmetro fora de `token` lança `TypeError`.
   */
  static build(scheme: string, params: Readonly<Record<string, string | undefined>> = {}): string {
    AuthChallenge.#scheme(scheme)
    const parts: string[] = []
    for (const [name, value] of Object.entries(params)) {
      if (!AuthChallenge.TOKEN.test(name)) throw new TypeError(`Invalid auth-param name: ${JSON.stringify(name)}`)
      if (value !== undefined) parts.push(`${name}="${AuthChallenge.quote(value)}"`)
    }
    return parts.length > 0 ? `${scheme} ${parts.join(', ')}` : scheme
  }
}
