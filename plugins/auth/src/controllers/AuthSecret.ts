import { createHash, timingSafeEqual } from 'node:crypto'

/**
 * Conjunto de segredos comparados em tempo constante (OWASP REST Security).
 * Os digests SHA-256 dos segredos guardados são calculados uma vez, no
 * construtor; cada busca faz um único hash do candidato.
 */
export class AuthSecret {
  readonly #digests: readonly Buffer[]

  constructor(secrets: readonly string[]) {
    this.#digests = secrets.map((secret) => AuthSecret.#digest(secret))
  }

  get size(): number {
    return this.#digests.length
  }

  /** Procura `candidate` em todos os digests, sem sair cedo; devolve o índice ou `-1`. */
  indexOf(candidate: string): number {
    const digest = AuthSecret.#digest(candidate)
    let found = -1
    for (const [index, stored] of this.#digests.entries()) {
      if (timingSafeEqual(digest, stored) && found === -1) found = index
    }
    return found
  }

  /**
   * `true` se `a` e `b` são iguais. Os dois lados viram SHA-256 antes do
   * `timingSafeEqual`: tamanhos diferentes não lançam nem vazam o tamanho.
   */
  static equals(a: string, b: string): boolean {
    return timingSafeEqual(AuthSecret.#digest(a), AuthSecret.#digest(b))
  }

  static #digest(value: string): Buffer {
    return createHash('sha256').update(value).digest()
  }
}
