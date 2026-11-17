import { Mixin } from '@asterflow/plugin'
import { AsterRequest } from '@asterflow/request'
import type { UnsignResult } from '../types/cookie'
import { CookieState } from './CookieState'
import { CookieStore } from './CookieStore'

/**
 * Cookies no `Request`, adicionados por mixin uma vez por app.
 *
 * - `cookies` é lazy: o header só é lido/parseado no primeiro acesso e o
 *   resultado (congelado) vira propriedade própria da instância. O setter mantém
 *   `request.extend({ cookies })` funcionando (atribuir a um getter sem setter lança).
 * - Numa rota com `.cookies(schema)`, `cookies` passa a ser a saída do schema
 *   (assinados já verificados, chaves fora do schema removidas pelo zod).
 * - `getCookie`/`getSignedCookie`/`unsignCookie` sempre leem o header cru (um
 *   objeto congelado guardado fora da instância), então outros plugins (ex.:
 *   `@asterflow/auth`) enxergam todos os cookies em qualquer rota e escrever em
 *   `request.cookies` não muda o que eles leem.
 */
@Mixin.target(AsterRequest, { name: 'CookieRequest' })
export class CookieRequest extends Mixin.of(AsterRequest) {
  get cookies(): Readonly<Record<string, string>> {
    const cookies = CookieStore.raw(this)
    this.cookies = cookies
    return cookies
  }

  /** Grava `cookies` como propriedade própria (cache por requisição / visão tipada do schema). */
  set cookies(value: Readonly<Record<string, string>>) {
    Object.defineProperty(this, 'cookies', { value, writable: true, configurable: true, enumerable: true })
  }

  /** Valor cru (decodificado) do header `Cookie`, independente do schema da rota. */
  getCookie(name: string): string | undefined {
    return CookieStore.raw(this)[name]
  }

  /**
   * Verifica um cookie assinado do header (em cache por requisição; resultado
   * congelado): `value`, `rotated` (segredo antigo: reemita com
   * `response.resignCookie`) e `expiresAt`. `undefined` se ausente, adulterado
   * ou expirado. Sem `secrets` lança `SECRET_MISSING`.
   */
  unsignCookie(name: string): UnsignResult | undefined {
    return CookieStore.unsign(this, name, () => CookieState.signer(this))
  }

  /** Valor de um cookie assinado, ou `undefined` se ausente/adulterado/expirado. Sem `secrets` lança `SECRET_MISSING`. */
  getSignedCookie(name: string): string | undefined {
    return this.unsignCookie(name)?.value
  }

  /** `true` se o cookie assinado é válido mas foi assinado por um segredo antigo (reemita com `resignCookie`). */
  isCookieRotated(name: string): boolean {
    return this.unsignCookie(name)?.rotated === true
  }
}
