/**
 * Option validation (internal, not exported by the package). Every error is a
 * `TypeError` with the option path, so that `listen()` fails with a
 * message pointing at the wrong key.
 */
export class HelmetValidation {
  /** Requires a plain object (not `null`, not an array). */
  static options(path: string, value: unknown): Readonly<Record<string, unknown>> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new TypeError(`helmet: ${path} must be an object`)
    }
    return value as Record<string, unknown>
  }

  /** `false` => `null` (disabled); `true`/`undefined` => `{}` (defaults); object => itself. */
  static section(path: string, value: unknown): Readonly<Record<string, unknown>> | null {
    if (value === false) return null
    if (value === true || value === undefined) return {}
    return HelmetValidation.options(path, value)
  }

  /** Rejects unknown keys; `aliases` suggests the right name ("Did you mean"). */
  static keys(path: string, value: object, allowed: readonly string[], aliases: Readonly<Record<string, string>> = {}): void {
    for (const key of Object.keys(value)) {
      if (allowed.includes(key)) continue
      const where = path ? ` in ${path}` : ''
      const hint = Object.hasOwn(aliases, key) ? ` Did you mean "${aliases[key]}"?` : ` Known options: ${allowed.join(', ')}.`
      throw new TypeError(`helmet: unknown option "${key}"${where}.${hint}`)
    }
  }

  /** Optional boolean with a default. */
  static flag(path: string, value: unknown, fallback: boolean): boolean {
    if (value === undefined) return fallback
    if (typeof value !== 'boolean') throw new TypeError(`helmet: ${path} must be a boolean`)
    return value
  }

  /** One of the allowed values (exact comparison), or the default when `undefined`. */
  static oneOf<T extends string>(path: string, value: unknown, allowed: readonly T[], fallback: T): T {
    if (value === undefined) return fallback
    if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
      throw new TypeError(`helmet: ${path} must be one of ${allowed.map((item) => `"${item}"`).join(', ')}, got ${HelmetValidation.show(value)}`)
    }
    return value as T
  }

  /** Short representation of a value for error messages. */
  static show(value: unknown): string {
    return typeof value === 'string' ? `"${value}"` : String(value)
  }
}
