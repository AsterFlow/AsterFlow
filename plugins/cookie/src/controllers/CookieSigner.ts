import { createHmac, createSecretKey, timingSafeEqual, type KeyObject } from 'node:crypto'
import type { CookieSignOptions, UnsignResult } from '../types/cookie'
import { CookieError } from './CookieError'
import { CookieSerializer } from './CookieSerializer'

/** Tamanho de um HMAC-SHA256 em base64url sem padding. */
const SIGNATURE_LENGTH = 43
/** Rótulo da chave derivada dos valores com expiração (separação de domínio do MAC). */
const EXPIRING_LABEL = 'asterflow.cookie.expiring'
/** Expiração embutida: segundos Unix em base36. */
const STAMP = /^[0-9a-z]{1,11}$/

interface SignerKeys {
  readonly plain: KeyObject
  readonly expiring: KeyObject
}

/**
 * Assinatura de cookies com HMAC-SHA256: `valor.base64url(hmac(segredo, "nome=valor"))`.
 *
 * - O MAC cobre o nome: um valor assinado não pode ser movido para outro cookie.
 *   O nome precisa ser um token RFC 7230 (`CookieSerializer.NAME`, sem `=`), então
 *   `nome=valor` é inequívoco: `sign` lança `INVALID_NAME` e `unsign` devolve `undefined`.
 * - A expiração assinada é limitada a `CookieSerializer.MAX_AGE` (400 dias), igual
 *   ao limite do navegador, então o tempo sob o MAC nunca passa do `Max-Age` enviado.
 * - Rotação: `secrets[0]` assina; todos os segredos verificam, em ordem.
 * - Comparação em tempo constante (`timingSafeEqual`, após checar o tamanho).
 * - `sign(..., { maxAge })` (ou `{ expiresAt }`) embute a expiração sob o MAC (`valor.expiraEm.mac`,
 *   com uma chave derivada própria, então os dois formatos nunca se confundem);
 *   sem `maxAge` o signer só garante integridade, e quem consome deve impor a
 *   expiração da sessão.
 */
export class CookieSigner {
  /** Tamanho mínimo recomendado de um segredo (256 bits). */
  static readonly MIN_SECRET_BYTES = 32

  // Privados: `JSON.stringify`, `util.inspect` e loggers nunca enxergam os segredos (OWASP Secrets Management).
  readonly #secrets: readonly string[]
  readonly #keys: readonly SignerKeys[]

  constructor(secrets: string | readonly string[]) {
    const list = typeof secrets === 'string' ? [secrets] : [...secrets]
    if (list.length === 0) throw new CookieError('At least one cookie secret is required', 'SECRET_MISSING')
    if (list.some((secret) => typeof secret !== 'string' || secret.length === 0)) {
      throw new CookieError('Cookie secrets must be non-empty strings', 'INVALID_SECRET')
    }
    this.#secrets = Object.freeze(list)
    // Chaves montadas uma vez: cada sign/unsign reaproveita o KeyObject em vez de reconverter o segredo.
    this.#keys = list.map((secret) => ({
      plain: createSecretKey(Buffer.from(secret)),
      expiring: createSecretKey(createHmac('sha256', secret).update(EXPIRING_LABEL).digest())
    }))
  }

  /** Quantidade de segredos (o primário assina, todos verificam). */
  get size(): number {
    return this.#secrets.length
  }

  /** `true` se algum segredo tem menos que `MIN_SECRET_BYTES` bytes. */
  get hasWeakSecret(): boolean {
    return this.#secrets.some((secret) => Buffer.byteLength(secret) < CookieSigner.MIN_SECRET_BYTES)
  }

  /** Só metadados: `JSON.stringify(signer)` nunca inclui os segredos. */
  toJSON(): { secrets: number } {
    return { secrets: this.size }
  }

  /** `util.inspect`/`console.log` (Node e Bun) mostram o signer sem os segredos. */
  [Symbol.for('nodejs.util.inspect.custom')](): string {
    return `CookieSigner { secrets: ${this.size} [redacted] }`
  }

  sign(name: string, value: string, options?: CookieSignOptions): string {
    if (!CookieSigner.#validName(name)) throw new CookieError(`Invalid cookie name: ${JSON.stringify(name)}`, 'INVALID_NAME')
    if (typeof value !== 'string') throw new CookieError('Cookie value must be a string', 'INVALID_VALUE')
    const keys = this.#keys[0]!
    const stamp = CookieSigner.#stamp(options)
    if (stamp === undefined) return `${value}.${CookieSigner.#mac(keys.plain, name, value)}`
    const payload = `${value}.${stamp.toString(36)}`
    return `${payload}.${CookieSigner.#mac(keys.expiring, name, payload)}`
  }

  /** Resultado congelado se a assinatura confere com algum segredo (e não expirou); `undefined` caso contrário. */
  unsign(name: string, signed: string): UnsignResult | undefined {
    if (!CookieSigner.#validName(name) || typeof signed !== 'string') return undefined
    const dot = signed.lastIndexOf('.')
    if (dot === -1) return undefined
    const payload = signed.slice(0, dot)
    const given = Buffer.from(signed.slice(dot + 1))
    if (given.length !== SIGNATURE_LENGTH) return undefined

    const stampAt = payload.lastIndexOf('.')
    const stamp = payload.slice(stampAt + 1)
    const expiring = stampAt !== -1 && STAMP.test(stamp)

    for (const [index, keys] of this.#keys.entries()) {
      if (CookieSigner.#equal(CookieSigner.#mac(keys.plain, name, payload), given)) {
        return Object.freeze({ value: payload, rotated: index > 0 })
      }
      if (expiring && CookieSigner.#equal(CookieSigner.#mac(keys.expiring, name, payload), given)) {
        const expiresAt = Number.parseInt(stamp, 36) * 1000
        // Carimbos fora do intervalo de `Date` (ex.: assinados antes do limite de 400 dias) nunca valem.
        return expiresAt > Date.now() && Number.isFinite(new Date(expiresAt).getTime())
          ? Object.freeze({ value: payload.slice(0, stampAt), rotated: index > 0, expiresAt: new Date(expiresAt) })
          : undefined
      }
    }
    return undefined
  }

  /** Atalho de `unsign` que devolve só o valor. */
  verify(name: string, signed: string): string | undefined {
    return this.unsign(name, signed)?.value
  }

  /** Expiração em segundos Unix a embutir (`undefined`: sem expiração assinada). */
  static #stamp(options: CookieSignOptions | undefined): number | undefined {
    const { maxAge, expiresAt } = options ?? {}
    if (maxAge !== undefined && expiresAt !== undefined) throw CookieSigner.#option('maxAge and expiresAt are mutually exclusive')
    const now = Math.floor(Date.now() / 1000)
    if (expiresAt !== undefined) {
      // Valida o instante cru e arredonda para cima: um Date < 1 s no futuro continua válido.
      const time = expiresAt instanceof Date ? expiresAt.getTime() : Number.NaN
      if (!(time > Date.now())) throw CookieSigner.#option('expiresAt must be a valid future Date')
      return Math.min(Math.ceil(time / 1000), now + CookieSerializer.MAX_AGE)
    }
    if (maxAge === undefined) return undefined
    if (!Number.isSafeInteger(maxAge) || maxAge <= 0) throw CookieSigner.#option('maxAge must be a positive safe integer (seconds)')
    return now + Math.min(maxAge, CookieSerializer.MAX_AGE)
  }

  static #option(message: string): CookieError {
    return new CookieError(message, 'INVALID_OPTION')
  }

  static #equal(expected: string, given: Buffer): boolean {
    return timingSafeEqual(Buffer.from(expected), given)
  }

  static #validName(name: string): boolean {
    return typeof name === 'string' && CookieSerializer.NAME.test(name)
  }

  static #mac(key: KeyObject, name: string, value: string): string {
    return createHmac('sha256', key).update(`${name}=${value}`).digest('base64url')
  }
}
