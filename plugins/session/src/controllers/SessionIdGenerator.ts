import { randomBytes } from 'node:crypto'

/** Opaque session IDs: 256 CSPRNG bits in base64url (OWASP: >= 64 bits). */
export class SessionIdGenerator {
  static readonly PATTERN = /^[A-Za-z0-9_-]{43}$/
  /** Length limit for IDs from a custom `generateId`. */
  static readonly MAX_TOKEN_LENGTH = 256

  static generate(): string {
    return randomBytes(32).toString('base64url')
  }

  /** Format of the default ID (default cookie validator before `store.get`). */
  static isValid(id: unknown): id is string {
    return typeof id === 'string' && SessionIdGenerator.PATTERN.test(id)
  }

  /** Default validator with a custom `generateId`: string of 1 to `MAX_TOKEN_LENGTH` characters. */
  static isToken(id: unknown): id is string {
    return typeof id === 'string' && id.length > 0 && id.length <= SessionIdGenerator.MAX_TOKEN_LENGTH
  }
}
