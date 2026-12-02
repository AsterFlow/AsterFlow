import type { JWTPayload } from '../types/jwt'
import type { JWTVerifyResult, VerifiedToken } from '../types/verify'

/**
 * Bounded map of token -> signature-checked result for `JWT.verify()`.
 * Least recently used eviction: a hit moves the entry to the end of the `Map`
 * order and an insert beyond `max` drops the first (oldest) one.
 *
 * Every read and write copies the claims, so what a handler does to `request.jwt`
 * never reaches the next request. The caller decides on each hit whether the keys
 * behind an entry are still trusted; an entry that is not is dropped.
 */
export class VerifyCache {
  readonly #entries = new Map<string, VerifiedToken>()

  /** @param max Maximum number of entries (a positive integer). */
  constructor(readonly max: number) {}

  get size(): number {
    return this.#entries.size
  }

  /** Copy of the cached result, or `undefined`; `isTrusted` checks the keys that verified it. */
  get(token: string, isTrusted: (entry: VerifiedToken) => boolean): JWTVerifyResult<JWTPayload> | undefined {
    const entry = this.#entries.get(token)
    if (!entry) return undefined
    this.#entries.delete(token)
    if (!isTrusted(entry)) return undefined
    this.#entries.set(token, entry)
    return VerifyCache.#copy(entry.result)
  }

  set(token: string, { result, epoch, revision }: VerifiedToken): void {
    this.#entries.delete(token)
    this.#entries.set(token, { result: VerifyCache.#copy(result), epoch, revision })
    if (this.#entries.size > this.max) this.#entries.delete(this.#entries.keys().next().value!)
  }

  delete(token: string): void {
    this.#entries.delete(token)
  }

  /** Deep copy of parsed JSON (several times cheaper than `structuredClone` for claims). */
  static #copy<T>(value: T): T {
    if (typeof value !== 'object' || value === null) return value
    if (Array.isArray(value)) return value.map((item: unknown) => VerifyCache.#copy(item)) as T
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value)) {
      const copied = VerifyCache.#copy((value as Record<string, unknown>)[key])
      // `JSON.parse` creates `__proto__` as an own key; a plain assignment would set the prototype.
      if (key === '__proto__') Object.defineProperty(out, key, { value: copied, writable: true, enumerable: true, configurable: true })
      else out[key] = copied
    }
    return out as T
  }
}
