import type { CookieOptions } from '../types/cookie'
import { CookieError } from './CookieError'

const SAME_SITE: Record<string, string> = { strict: 'Strict', lax: 'Lax', none: 'None' }
const PRIORITY: Record<string, string> = { low: 'Low', medium: 'Medium', high: 'High' }
const DOMAIN = /^\.?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i
// %x20-3A / %x3D-7E: sem `;`, `<` e caracteres de controle.
const PATH = /^[ -:=-~]*$/
const MIN_EXPIRES = Date.UTC(1601, 0, 1)
const MAX_EXPIRES = Date.UTC(10000, 0, 1)

/**
 * Gera linhas `Set-Cookie` validadas (RFC 6265 §4.1 / 6265bis §4.1, §5.6).
 * O valor é sempre codificado com `encodeURIComponent` (saída só com cookie-octets).
 * `Max-Age`/`Expires` acima de 400 dias são limitados a `MAX_AGE`.
 * Ordem dos atributos: Max-Age; Domain; Path; Expires; HttpOnly; Secure; Partitioned; Priority; SameSite.
 */
export class CookieSerializer {
  /** `token` da RFC 7230. */
  static readonly NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
  /** Limite de `nome + valor` (6265bis §5.6): o navegador ignora cookies maiores. */
  static readonly MAX_SIZE = 4096
  /** Limite dos valores de `Domain`/`Path`. */
  static readonly MAX_ATTRIBUTE_SIZE = 1024
  /** Teto de `Max-Age`/`Expires` em segundos: 400 dias (6265bis §4.1.2.1/§4.1.2.2; o navegador corta no mesmo valor). */
  static readonly MAX_AGE = 34_560_000

  /**
   * Mescla camadas de opções da esquerda para a direita, ignorando chaves
   * `undefined` (`{ path: undefined }` não apaga o `Path=/` dos defaults).
   */
  static mergeOptions(...layers: (Readonly<CookieOptions> | undefined)[]): CookieOptions {
    const merged: Record<string, unknown> = {}
    for (const layer of layers) {
      for (const [key, value] of Object.entries(layer ?? {})) if (value !== undefined) merged[key] = value
    }
    return merged as CookieOptions
  }

  /**
   * Vida útil em segundos que as opções dão ao cookie (`maxAge` tem precedência
   * sobre `expires`), já limitada a `MAX_AGE`; `undefined` para cookie de sessão
   * ou que já expira.
   */
  static lifetime(options: Readonly<CookieOptions>): number | undefined {
    const seconds = options.maxAge ?? (options.expires instanceof Date ? Math.ceil((options.expires.getTime() - Date.now()) / 1000) : Number.NaN)
    return seconds > 0 ? Math.min(seconds, CookieSerializer.MAX_AGE) : undefined
  }

  /** Linha completa: `nome=valor; Atributos...`. */
  static serialize(name: string, value: string, options: CookieOptions = {}): string {
    const attributes = CookieSerializer.attributes(name, options)
    const encoded = CookieSerializer.encode(value)
    if (name.length + encoded.length > CookieSerializer.MAX_SIZE) {
      throw new CookieError(`Cookie "${name}" exceeds ${CookieSerializer.MAX_SIZE} bytes`, 'TOO_LARGE')
    }
    return `${name}=${encoded}${attributes}`
  }

  /** Só a parte de atributos (`; Path=/; HttpOnly...`), validando nome, opções e prefixos. */
  static attributes(name: string, options: CookieOptions = {}): string {
    if (typeof name !== 'string' || !CookieSerializer.NAME.test(name)) {
      throw new CookieError(`Invalid cookie name: ${JSON.stringify(name)}`, 'INVALID_NAME')
    }
    CookieSerializer.#checkPrefix(name, options)

    let out = ''
    if (options.maxAge !== undefined) {
      if (!Number.isSafeInteger(options.maxAge)) throw CookieSerializer.#option('maxAge must be a safe integer (seconds)')
      // RFC 6265 §4.1.1: `Max-Age` é não negativo; `<= 0` vira `0` (expira na hora).
      out += `; Max-Age=${Math.max(0, Math.min(options.maxAge, CookieSerializer.MAX_AGE))}`
    }
    if (options.domain !== undefined) {
      if (typeof options.domain !== 'string' || options.domain.length > CookieSerializer.MAX_ATTRIBUTE_SIZE || !DOMAIN.test(options.domain)) {
        throw CookieSerializer.#option('Invalid domain')
      }
      out += `; Domain=${options.domain}`
    }
    if (options.path !== undefined) {
      // Path vazio ou sem `/` inicial vira o default-path da requisição no navegador (RFC 6265 §5.2.4): escopo imprevisível.
      if (typeof options.path !== 'string' || !options.path.startsWith('/')) throw CookieSerializer.#option('path must start with "/"')
      if (options.path.length > CookieSerializer.MAX_ATTRIBUTE_SIZE || !PATH.test(options.path)) throw CookieSerializer.#option('Invalid path')
      out += `; Path=${options.path}`
    }
    if (options.expires !== undefined) {
      const time = options.expires instanceof Date ? options.expires.getTime() : Number.NaN
      if (!(time >= MIN_EXPIRES && time < MAX_EXPIRES)) throw CookieSerializer.#option('expires must be a valid Date between 1601 and 9999')
      out += `; Expires=${new Date(Math.min(time, Date.now() + CookieSerializer.MAX_AGE * 1000)).toUTCString()}`
    }
    if (options.httpOnly) out += '; HttpOnly'
    if (options.secure) out += '; Secure'
    if (options.partitioned) {
      if (!options.secure) throw CookieSerializer.#option('partitioned requires secure')
      out += '; Partitioned'
    }
    if (options.priority !== undefined) {
      const priority = PRIORITY[String(options.priority).toLowerCase()]
      if (!priority) throw CookieSerializer.#option(`Invalid priority: ${String(options.priority)}`)
      out += `; Priority=${priority}`
    }
    if (options.sameSite !== undefined && options.sameSite !== false) {
      const sameSite = options.sameSite === true ? 'Strict' : SAME_SITE[String(options.sameSite).toLowerCase()]
      if (!sameSite) throw CookieSerializer.#option(`Invalid sameSite: ${String(options.sameSite)}`)
      if (sameSite === 'None' && !options.secure) throw CookieSerializer.#option('sameSite=None requires secure')
      out += `; SameSite=${sameSite}`
    }
    return out
  }

  /** `encodeURIComponent` (cookie-octets); string inválida (surrogate solto) vira `INVALID_VALUE`. */
  static encode(value: string): string {
    if (typeof value !== 'string') throw new CookieError('Cookie value must be a string', 'INVALID_VALUE')
    try {
      return encodeURIComponent(value)
    } catch {
      throw new CookieError('Cookie value is not a well-formed string', 'INVALID_VALUE')
    }
  }

  /**
   * Prefixos (6265bis §4.1.3, comparação sem diferenciar maiúsculas, como os navegadores):
   * `__Secure-` exige Secure; `__Host-` exige Secure, `Path=/` e nenhum Domain;
   * `__Http-` e `__Host-Http-` exigem também HttpOnly.
   */
  static #checkPrefix(name: string, options: CookieOptions): void {
    const lower = name.toLowerCase()
    if (lower.startsWith('__secure-') && !options.secure) {
      throw new CookieError(`Cookie "${name}" requires secure`, 'PREFIX_VIOLATION')
    }
    if (lower.startsWith('__host-') && (!options.secure || options.path !== '/' || options.domain !== undefined)) {
      throw new CookieError(`Cookie "${name}" requires secure, path "/" and no domain`, 'PREFIX_VIOLATION')
    }
    if ((lower.startsWith('__http-') || lower.startsWith('__host-http-')) && (!options.secure || !options.httpOnly)) {
      throw new CookieError(`Cookie "${name}" requires secure and httpOnly`, 'PREFIX_VIOLATION')
    }
  }

  static #option(message: string): CookieError {
    return new CookieError(message, 'INVALID_OPTION')
  }
}
