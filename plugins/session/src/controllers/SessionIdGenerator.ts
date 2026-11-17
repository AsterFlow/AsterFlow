import { randomBytes } from 'node:crypto'

/** IDs de sessão opacos: 256 bits de CSPRNG em base64url (OWASP: >= 64 bits). */
export class SessionIdGenerator {
  static readonly PATTERN = /^[A-Za-z0-9_-]{43}$/
  /** Limite de tamanho para IDs de um `generateId` próprio. */
  static readonly MAX_TOKEN_LENGTH = 256

  static generate(): string {
    return randomBytes(32).toString('base64url')
  }

  /** Formato do ID padrão (validador padrão do cookie antes do `store.get`). */
  static isValid(id: unknown): id is string {
    return typeof id === 'string' && SessionIdGenerator.PATTERN.test(id)
  }

  /** Validador padrão com `generateId` próprio: string de 1 a `MAX_TOKEN_LENGTH` caracteres. */
  static isToken(id: unknown): id is string {
    return typeof id === 'string' && id.length > 0 && id.length <= SessionIdGenerator.MAX_TOKEN_LENGTH
  }
}
