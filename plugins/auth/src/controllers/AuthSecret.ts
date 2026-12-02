import { createHash, timingSafeEqual } from 'node:crypto'

/**
 * Set of secrets compared in constant time (OWASP REST Security).
 * The SHA-256 digests of the stored secrets are computed once, in the
 * constructor; each lookup hashes the candidate exactly once.
 */
export class AuthSecret {
  readonly #digests: readonly Buffer[]

  constructor(secrets: readonly string[]) {
    this.#digests = secrets.map((secret) => AuthSecret.#digest(secret))
  }

  get size(): number {
    return this.#digests.length
  }

  /** Looks up `candidate` across all digests without exiting early; returns the index or `-1`. */
  indexOf(candidate: string): number {
    const digest = AuthSecret.#digest(candidate)
    let found = -1
    for (const [index, stored] of this.#digests.entries()) {
      if (timingSafeEqual(digest, stored) && found === -1) found = index
    }
    return found
  }

  /**
   * `true` if `a` and `b` are equal. Both sides are hashed with SHA-256 before
   * `timingSafeEqual`: different lengths neither throw nor leak the length.
   */
  static equals(a: string, b: string): boolean {
    return timingSafeEqual(AuthSecret.#digest(a), AuthSecret.#digest(b))
  }

  static #digest(value: string): Buffer {
    return createHash('sha256').update(value).digest()
  }
}
