import { stringifySetCookie } from 'cookie'
import type { CookieOptions } from '../types/cookie'
import { CookieError } from './CookieError'

const MIN_EXPIRES = Date.UTC(1601, 0, 1)
const MAX_EXPIRES = Date.UTC(10000, 0, 1)

/**
 * Builds `Set-Cookie` lines with `cookie` (jshttp), which validates the name, domain, path and
 * dates. On top of it, the policies of RFC 6265bis: prefixes, `Secure` for `SameSite=None` and
 * `Partitioned`, a leading `/` in `Path`, the 4096-byte limit and the 400-day cap.
 */
export class CookieSerializer {
  /** RFC 7230 `token`. */
  static readonly NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
  /** Limit of `name + value` (6265bis §5.6): browsers ignore larger cookies. */
  static readonly MAX_SIZE = 4096
  /** Limit of `Domain`/`Path` values (6265bis §5.6): browsers ignore longer ones. */
  static readonly MAX_ATTRIBUTE_SIZE = 1024
  /** Cap of `Max-Age`/`Expires` in seconds: 400 days (6265bis §4.1.2.1/§4.1.2.2; browsers cap at the same value). */
  static readonly MAX_AGE = 34_560_000

  /**
   * Merges option layers left to right, ignoring `undefined`
   * keys (`{ path: undefined }` does not erase the default `Path=/`).
   */
  static mergeOptions(...layers: (Readonly<CookieOptions> | undefined)[]): CookieOptions {
    const merged: Record<string, unknown> = {}
    for (const layer of layers) {
      for (const [key, value] of Object.entries(layer ?? {})) if (value !== undefined) merged[key] = value
    }
    return merged as CookieOptions
  }

  /**
   * Lifetime in seconds that the options give the cookie (`maxAge` takes precedence
   * over `expires`), already capped at `MAX_AGE`; `undefined` for a session cookie
   * or one that already expires.
   */
  static lifetime(options: Readonly<CookieOptions>): number | undefined {
    const seconds = options.maxAge ?? (options.expires instanceof Date ? Math.ceil((options.expires.getTime() - Date.now()) / 1000) : Number.NaN)
    return seconds > 0 ? Math.min(seconds, CookieSerializer.MAX_AGE) : undefined
  }

  /** Full line: `name=value; Attributes...`. */
  static serialize(name: string, value: string, options: CookieOptions = {}): string {
    if (typeof name !== 'string' || !CookieSerializer.NAME.test(name)) {
      throw new CookieError(`Invalid cookie name: ${JSON.stringify(name)}`, 'INVALID_NAME')
    }
    if (typeof value !== 'string' || !value.isWellFormed()) throw new CookieError('Cookie value must be a well-formed string', 'INVALID_VALUE')
    CookieSerializer.#check(name, options)

    let line: string
    try {
      line = stringifySetCookie({
        ...options,
        name,
        value,
        maxAge: options.maxAge === undefined ? undefined : Math.max(0, Math.min(options.maxAge, CookieSerializer.MAX_AGE)),
        expires: options.expires === undefined ? undefined : new Date(Math.min(options.expires.getTime(), Date.now() + CookieSerializer.MAX_AGE * 1000)),
        priority: options.priority?.toLowerCase() as 'low' | 'medium' | 'high' | undefined,
        sameSite: typeof options.sameSite === 'string' ? options.sameSite.toLowerCase() as 'lax' | 'strict' | 'none' : options.sameSite
      })
    } catch (cause) {
      throw new CookieError(cause instanceof Error ? cause.message : 'Invalid cookie option', 'INVALID_OPTION', { cause })
    }
    const size = line.indexOf(';') === -1 ? line.length : line.indexOf(';')
    if (size - 1 > CookieSerializer.MAX_SIZE) throw new CookieError(`Cookie "${name}" exceeds ${CookieSerializer.MAX_SIZE} bytes`, 'TOO_LARGE')
    return line
  }

  /** Policies `cookie` does not enforce (RFC 6265bis). */
  static #check(name: string, options: CookieOptions): void {
    const { maxAge, expires, path, secure, httpOnly, domain, partitioned, sameSite } = options
    if (maxAge !== undefined && !Number.isSafeInteger(maxAge)) throw CookieSerializer.#option('maxAge must be a safe integer (seconds)')
    const time = expires instanceof Date ? expires.getTime() : Number.NaN
    if (expires !== undefined && !(time >= MIN_EXPIRES && time < MAX_EXPIRES)) throw CookieSerializer.#option('expires must be a valid Date between 1601 and 9999')
    if (domain !== undefined && (typeof domain !== 'string' || domain.length > CookieSerializer.MAX_ATTRIBUTE_SIZE)) throw CookieSerializer.#option('Invalid domain')
    if (typeof path === 'string' && path.length > CookieSerializer.MAX_ATTRIBUTE_SIZE) throw CookieSerializer.#option('Invalid path')
    // An empty Path or one without a leading `/` becomes the request's default-path in the browser (RFC 6265 §5.2.4).
    if (path !== undefined && (typeof path !== 'string' || !path.startsWith('/'))) throw CookieSerializer.#option('path must start with "/"')
    if (partitioned && !secure) throw CookieSerializer.#option('partitioned requires secure')
    if (typeof sameSite === 'string' && sameSite.toLowerCase() === 'none' && !secure) throw CookieSerializer.#option('sameSite=None requires secure')

    // Prefixes (6265bis §4.1.3, case-insensitive like browsers).
    const lower = name.toLowerCase()
    if (lower.startsWith('__secure-') && !secure) {
      throw new CookieError(`Cookie "${name}" requires secure`, 'PREFIX_VIOLATION')
    }
    if (lower.startsWith('__host-') && (!secure || path !== '/' || domain !== undefined)) {
      throw new CookieError(`Cookie "${name}" requires secure, path "/" and no domain`, 'PREFIX_VIOLATION')
    }
    if ((lower.startsWith('__http-') || lower.startsWith('__host-http-')) && (!secure || !httpOnly)) {
      throw new CookieError(`Cookie "${name}" requires secure and httpOnly`, 'PREFIX_VIOLATION')
    }
  }

  static #option(message: string): CookieError {
    return new CookieError(message, 'INVALID_OPTION')
  }
}
