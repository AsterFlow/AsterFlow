/**
 * Validação das opções (interno, não exportado pelo pacote). Todo erro é um
 * `TypeError` com o caminho da opção, para que o `listen()` falhe com uma
 * mensagem que aponta a chave errada.
 */
export class HelmetValidation {
  /** Exige um objeto simples (não `null`, não array). */
  static options(path: string, value: unknown): Readonly<Record<string, unknown>> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new TypeError(`helmet: ${path} must be an object`)
    }
    return value as Record<string, unknown>
  }

  /** `false` => `null` (desligado); `true`/`undefined` => `{}` (defaults); objeto => ele mesmo. */
  static section(path: string, value: unknown): Readonly<Record<string, unknown>> | null {
    if (value === false) return null
    if (value === true || value === undefined) return {}
    return HelmetValidation.options(path, value)
  }

  /** Recusa chaves desconhecidas; `aliases` sugere o nome certo ("Did you mean"). */
  static keys(path: string, value: object, allowed: readonly string[], aliases: Readonly<Record<string, string>> = {}): void {
    for (const key of Object.keys(value)) {
      if (allowed.includes(key)) continue
      const where = path ? ` in ${path}` : ''
      const hint = Object.hasOwn(aliases, key) ? ` Did you mean "${aliases[key]}"?` : ` Known options: ${allowed.join(', ')}.`
      throw new TypeError(`helmet: unknown option "${key}"${where}.${hint}`)
    }
  }

  /** Booleano opcional com default. */
  static flag(path: string, value: unknown, fallback: boolean): boolean {
    if (value === undefined) return fallback
    if (typeof value !== 'boolean') throw new TypeError(`helmet: ${path} must be a boolean`)
    return value
  }

  /** Um dos valores permitidos (comparação exata), ou o default quando `undefined`. */
  static oneOf<T extends string>(path: string, value: unknown, allowed: readonly T[], fallback: T): T {
    if (value === undefined) return fallback
    if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
      throw new TypeError(`helmet: ${path} must be one of ${allowed.map((item) => `"${item}"`).join(', ')}, got ${HelmetValidation.show(value)}`)
    }
    return value as T
  }

  /** Representação curta de um valor para mensagens de erro. */
  static show(value: unknown): string {
    return typeof value === 'string' ? `"${value}"` : String(value)
  }
}
