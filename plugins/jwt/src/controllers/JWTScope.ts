import type { JWTPayload } from '../types/jwt'

/** Escopos do token: `scope` (string separada por espaço ou array, RFC 9068) e `scp` (Okta/Azure). */
export class JWTScope {
  /** `scope-token` da RFC 6749 §3.3: `%x21 / %x23-5B / %x5D-7E`. */
  static readonly TOKEN = /^[\x21\x23-\x5B\x5D-\x7E]+$/

  static of(payload: JWTPayload): Set<string> {
    const scopes = new Set<string>()
    for (const claim of [payload.scope, payload.scp]) {
      const values = typeof claim === 'string' ? claim.split(' ') : Array.isArray(claim) ? claim : []
      for (const value of values) if (typeof value === 'string' && value !== '') scopes.add(value)
    }
    return scopes
  }

  static hasAll(payload: JWTPayload, required: readonly string[]): boolean {
    const granted = JWTScope.of(payload)
    return required.every((scope) => granted.has(scope))
  }

  /** Valida os escopos de uma rota na definição (`.jwt({ scopes })`). */
  static assertValid(scopes: readonly string[]): void {
    for (const scope of scopes) {
      if (typeof scope !== 'string' || !JWTScope.TOKEN.test(scope)) {
        throw new TypeError(`Invalid scope token: ${JSON.stringify(scope)}`)
      }
    }
  }
}
