import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { CookieSigner } from '@asterflow/cookie'

/**
 * Tokens double-submit assinados (OWASP "Signed Double-Submit Cookie"):
 * `sha256(sessionId).aleatório`, assinado com `CookieSigner` (o MAC cobre o
 * nome do cookie). O hash prende o token à sessão sem expor o identificador.
 *
 * Sem `sessionId` todos os tokens ficam presos a `sha256('')`: viram um
 * double-submit apenas assinado (o plugin avisa no `listen()`).
 *
 * @internal
 */
export class CsrfTokens {
  /** Tamanho máximo aceito de um token enviado (antes de qualquer cópia/comparação). */
  static readonly MAX_LENGTH = 512
  /**
   * Teto de `tokenBytes`: com 64 bytes o token assinado tem ~174 chars e o
   * mascarado ~464, abaixo de `MAX_LENGTH` (testado).
   */
  static readonly MAX_BYTES = 64

  /**
   * `true` se o valor enviado tem forma de token: até `MAX_LENGTH` e sem `,`
   * (header repetido que o adapter juntou como `a, b`).
   */
  static wellFormed(value: string): boolean {
    return value.length <= CsrfTokens.MAX_LENGTH && !value.includes(',')
  }

  /** `bytes` aleatórios em base64url. */
  static generate(bytes = 32): string {
    return randomBytes(bytes).toString('base64url')
  }

  /** Token assinado para o cookie `name`, preso a `sessionId`. */
  static sign(signer: CookieSigner, name: string, sessionId: string | undefined, bytes = 32): string {
    return signer.sign(name, `${CsrfTokens.#bind(sessionId)}.${CsrfTokens.generate(bytes)}`)
  }

  /**
   * Resultado da verificação de um token assinado: `undefined` se adulterado ou
   * de outra sessão; `{ rotated }` indica um segredo antigo (reemitir).
   */
  static verify(signer: CookieSigner, name: string, sessionId: string | undefined, signed: string): { rotated: boolean } | undefined {
    const result = signer.unsign(name, signed)
    if (!result) return undefined
    const dot = result.value.indexOf('.')
    if (dot === -1 || !CsrfTokens.equal(result.value.slice(0, dot), CsrfTokens.#bind(sessionId))) return undefined
    return { rotated: result.rotated }
  }

  /** Comparação em tempo constante (tamanho checado antes). */
  static equal(a: string, b: string): boolean {
    const left = Buffer.from(a)
    const right = Buffer.from(b)
    return left.length === right.length && timingSafeEqual(left, right)
  }

  /** Máscara anti-BREACH: `base64url(pad + (token XOR pad))`, diferente a cada chamada. */
  static mask(token: string): string {
    const raw = Buffer.from(token)
    const pad = randomBytes(raw.length)
    for (let i = 0; i < raw.length; i++) raw[i]! ^= pad[i]!
    return Buffer.concat([pad, raw]).toString('base64url')
  }

  /** Inverso de `mask`; `undefined` se o valor não tem a forma mascarada. */
  static unmask(value: string): string | undefined {
    if (!/^[\w-]+$/.test(value)) return undefined
    const bytes = Buffer.from(value, 'base64url')
    if (bytes.length === 0 || bytes.length % 2 !== 0) return undefined
    const half = bytes.length / 2
    const out = Buffer.alloc(half)
    for (let i = 0; i < half; i++) out[i] = bytes[i]! ^ bytes[half + i]!
    return out.toString()
  }

  /**
   * Compara o token guardado com o enviado; com `mask`, aceita também a forma
   * mascarada (ambas comparações em tempo constante).
   */
  static matches(stored: string, submitted: string, mask: boolean): boolean {
    const plain = CsrfTokens.equal(stored, submitted)
    if (!mask) return plain
    const unmasked = CsrfTokens.unmask(submitted)
    return (unmasked !== undefined && CsrfTokens.equal(stored, unmasked)) || plain
  }

  static #bind(sessionId: string | undefined): string {
    return createHash('sha256').update(sessionId ?? '').digest('base64url')
  }
}
