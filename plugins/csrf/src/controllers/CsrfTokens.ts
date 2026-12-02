import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { CookieSigner } from '@asterflow/cookie'

/**
 * Signed double-submit tokens (OWASP "Signed Double-Submit Cookie"):
 * `sha256(sessionId).random`, signed with `CookieSigner` (the MAC covers the
 * cookie name). The hash binds the token to the session without exposing the identifier.
 *
 * Without `sessionId` every token is bound to `sha256('')`: it becomes a
 * merely signed double-submit (the plugin warns in `listen()`).
 *
 * @internal
 */
export class CsrfTokens {
  /** Maximum accepted length of a submitted token (before any copy/comparison). */
  static readonly MAX_LENGTH = 512
  /**
   * Upper bound of `tokenBytes`: with 64 bytes the signed token is ~174 chars and the
   * masked one ~464, below `MAX_LENGTH` (tested).
   */
  static readonly MAX_BYTES = 64

  /**
   * `true` if the submitted value has the shape of a token: up to `MAX_LENGTH` and no `,`
   * (a repeated header that the adapter joined as `a, b`).
   */
  static wellFormed(value: string): boolean {
    return value.length <= CsrfTokens.MAX_LENGTH && !value.includes(',')
  }

  /** `bytes` random bytes in base64url. */
  static generate(bytes = 32): string {
    return randomBytes(bytes).toString('base64url')
  }

  /** Signed token for cookie `name`, bound to `sessionId`. */
  static sign(signer: CookieSigner, name: string, sessionId: string | undefined, bytes = 32): string {
    return signer.sign(name, `${CsrfTokens.#bind(sessionId)}.${CsrfTokens.generate(bytes)}`)
  }

  /**
   * Result of verifying a signed token: `undefined` if tampered with or
   * from another session; `{ rotated }` indicates an old secret (reissue).
   */
  static verify(signer: CookieSigner, name: string, sessionId: string | undefined, signed: string): { rotated: boolean } | undefined {
    const result = signer.unsign(name, signed)
    if (!result) return undefined
    const dot = result.value.indexOf('.')
    if (dot === -1 || !CsrfTokens.equal(result.value.slice(0, dot), CsrfTokens.#bind(sessionId))) return undefined
    return { rotated: result.rotated }
  }

  /** Constant-time comparison (length checked first). */
  static equal(a: string, b: string): boolean {
    const left = Buffer.from(a)
    const right = Buffer.from(b)
    return left.length === right.length && timingSafeEqual(left, right)
  }

  /** Anti-BREACH mask: `base64url(pad + (token XOR pad))`, different on every call. */
  static mask(token: string): string {
    const raw = Buffer.from(token)
    const pad = randomBytes(raw.length)
    for (let i = 0; i < raw.length; i++) raw[i]! ^= pad[i]!
    return Buffer.concat([pad, raw]).toString('base64url')
  }

  /** Inverse of `mask`; `undefined` if the value is not in masked form. */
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
   * Compares the stored token with the submitted one; with `mask`, also accepts the
   * masked form (both comparisons in constant time).
   */
  static matches(stored: string, submitted: string, mask: boolean): boolean {
    const plain = CsrfTokens.equal(stored, submitted)
    if (!mask) return plain
    const unmasked = CsrfTokens.unmask(submitted)
    return (unmasked !== undefined && CsrfTokens.equal(stored, unmasked)) || plain
  }

  /** Maximum number of memoized session bindings (FIFO eviction). */
  static readonly BIND_CACHE_SIZE = 1024
  static readonly #binds = new Map<string, string>()

  /** `sha256(sessionId)` in base64url, memoized (a session hashes once, not per request). */
  static #bind(sessionId: string | undefined): string {
    const id = sessionId ?? ''
    const binds = CsrfTokens.#binds
    let hash = binds.get(id)
    if (hash === undefined) {
      hash = createHash('sha256').update(id).digest('base64url')
      if (binds.size >= CsrfTokens.BIND_CACHE_SIZE) binds.delete(binds.keys().next().value!)
      binds.set(id, hash)
    }
    return hash
  }
}
