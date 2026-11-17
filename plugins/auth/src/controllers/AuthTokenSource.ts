import { CookieParser, type CookieSigner } from '@asterflow/cookie'
import { AuthChallenge } from '@asterflow/jwt'
import type { AsterRequest } from '@asterflow/request'
import { AuthErrorCodes } from '../types/auth'
import { AuthError } from './AuthError'

type Reader = (request: AsterRequest) => string | undefined

/**
 * De onde uma estratégia lê a credencial. `read` devolve `undefined` quando
 * não há credencial e lança `AuthError` (`INVALID_REQUEST`/`TOKEN_INVALID`)
 * quando ela existe mas está malformada ou adulterada.
 */
export class AuthTokenSource {
  private constructor(readonly kind: 'authorization' | 'header' | 'cookie' | 'query', readonly key: string, private readonly reader: Reader) {}

  read(request: AsterRequest): string | undefined {
    return this.reader(request)
  }

  /**
   * `Authorization: <scheme> <credencial>` via `AuthChallenge.parse` do `@asterflow/jwt`
   * (esquema sem caixa só em ASCII, RFC 9110 §11.1; credencial token68; até `MAX_LENGTH`).
   * Esquema diferente conta como ausente; o esquema certo com valor malformado (vazio, TAB,
   * espaço interno, header duplicado unido por vírgula, longo demais) lança `INVALID_REQUEST`
   * com o `JWTError` como `cause`. Esquema inválido lança `TypeError` na construção.
   */
  static authorization(scheme = 'Bearer'): AuthTokenSource {
    AuthChallenge.parse(scheme, undefined)
    return new AuthTokenSource('authorization', scheme, (request) => {
      try {
        return AuthChallenge.parse(scheme, request.getHeaders().authorization)
      } catch (cause) {
        throw AuthTokenSource.malformed(cause)
      }
    })
  }

  private static malformed(cause: unknown): AuthError {
    return new AuthError('Malformed authorization header', AuthErrorCodes.INVALID_REQUEST, { cause })
  }

  /** Valor cru de um header (`x-api-key`); vazio conta como ausente. */
  static header(name: string): AuthTokenSource {
    const key = name.toLowerCase()
    return new AuthTokenSource('header', key, (request) => request.getHeaders()[key] || undefined)
  }

  /**
   * Cookie `name`, lido com `CookieParser` (não depende do mixin do plugin de
   * cookies). Com `signer`, um valor sem assinatura válida lança `TOKEN_INVALID`.
   */
  static cookie(name: string, { signer }: { signer?: CookieSigner } = {}): AuthTokenSource {
    return new AuthTokenSource('cookie', name, (request) => {
      const value = CookieParser.parse(request.getHeaders().cookie)[name]
      if (!value) return undefined
      if (!signer) return value
      const verified = signer.verify(name, value)
      if (verified === undefined) throw new AuthError('Cookie signature mismatch', AuthErrorCodes.TOKEN_INVALID)
      return verified
    })
  }

  /**
   * Parâmetro da query string, lido da URL já analisada (`request.url`).
   * Evite para tokens (RFC 6750 §2.3); existe para API keys legadas.
   * Parâmetro repetido é ambíguo e lança `INVALID_REQUEST`.
   */
  static query(name: string): AuthTokenSource {
    return new AuthTokenSource('query', name, (request) => {
      const value = AuthTokenSource.queryParam(request, name)
      if (Array.isArray(value)) throw new AuthError('Repeated query credential', AuthErrorCodes.INVALID_REQUEST)
      return value || undefined
    })
  }

  /**
   * Valor de um parâmetro da query. `request.url` é `Analyze<string, any>` e hoje
   * devolve um `Map` (fixado pelos testes da fonte `query`); se o core mudar o
   * formato, cai para `URLSearchParams` sobre o pathname em vez de quebrar.
   * Repetido vira array.
   */
  private static queryParam(request: AsterRequest, name: string): string | string[] | undefined {
    const parsed: unknown = request.url.getSearchParams()
    if (parsed instanceof Map) return parsed.get(name) as string | string[] | undefined
    const pathname = request.getPathname()
    const params = new URLSearchParams(pathname.slice(pathname.indexOf('?') + 1 || pathname.length))
    const values = params.getAll(name)
    return values.length > 1 ? values : values[0]
  }
}
