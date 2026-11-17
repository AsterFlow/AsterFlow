import { AuthChallenge } from './AuthChallenge'

export interface BearerChallenge {
  realm: string
  error?: 'invalid_request' | 'invalid_token' | 'insufficient_scope'
  description?: string
  scope?: string
}

export interface BearerCredential {
  token: string
  source: 'header' | 'cookie'
}

/** Transporte do token (RFC 6750): header `Authorization`, cookie opcional e o desafio `WWW-Authenticate`. */
export class BearerToken {
  /**
   * `credentials = "Bearer" 1*SP b64token` (RFC 6750 §2.1); esquema sem caixa (RFC 9110 §11.1).
   * @deprecated o parser agora é `AuthChallenge.parse('Bearer', value)`; mantido por compatibilidade.
   */
  static readonly PATTERN = /^bearer +([A-Za-z0-9\-._~+/]+=*)$/i

  /**
   * Credencial da requisição: o header tem precedência sobre o cookie. Outro
   * esquema (`Basic ...`) conta como ausente; `Bearer` malformado (vazio,
   * token com espaço, header duplicado unido por vírgula) lança `INVALID_REQUEST`.
   */
  static fromHeaders(headers: Readonly<Record<string, string | undefined>>, cookieName?: string | false): BearerCredential | undefined {
    const header = BearerToken.fromAuthorization(headers.authorization)
    if (header !== undefined) return { token: header, source: 'header' }

    if (!cookieName) return undefined
    const token = BearerToken.readCookie(headers.cookie, cookieName)
    return token ? { token, source: 'cookie' } : undefined
  }

  /**
   * Só o valor do header `Authorization`: `undefined` quando ausente ou de outro
   * esquema; `Bearer` malformado (fora de b64token) lança `INVALID_REQUEST`.
   */
  static fromAuthorization(value: string | undefined): string | undefined {
    return AuthChallenge.parse('Bearer', value)
  }

  /** Primeiro cookie `name` (RFC 6265 §5.4), sem aspas e decodificado quando possível. */
  static readCookie(cookieHeader: string | undefined, name: string): string | undefined {
    if (!cookieHeader) return undefined
    for (const pair of cookieHeader.split(';')) {
      const index = pair.indexOf('=')
      if (index === -1 || pair.slice(0, index).trim() !== name) continue

      let value = pair.slice(index + 1).trim()
      if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1)
      try {
        return decodeURIComponent(value)
      } catch {
        return value
      }
    }
    return undefined
  }

  /** Valor do `WWW-Authenticate` (RFC 6750 §3) via `AuthChallenge`: todo valor vai em quoted-string escapada. */
  static challenge({ realm, error, description, scope }: BearerChallenge): string {
    return AuthChallenge.build('Bearer', {
      realm,
      error: error || undefined,
      error_description: error && description ? description : undefined,
      scope: scope || undefined
    })
  }
}
