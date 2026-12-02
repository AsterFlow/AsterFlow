/**
 * Parser for the `Cookie` header (RFC 6265 §5.4 / 6265bis §4.2.1).
 *
 * - Accepts a string or a list of headers (joined with `; `).
 * - Splits only on `;`; each pair breaks at the first `=` (a segment without `=` is ignored).
 * - Trims SP/HTAB from both ends of name and value; an empty name is ignored.
 * - Duplicate name: the first one wins. A pair of quotes wrapping the value is removed
 *   (`cookie-value = DQUOTE *cookie-octet DQUOTE`, like jshttp/cookie and Go net/http).
 * - Only decodes values containing `%`; a malformed `%` keeps the raw value (no throw).
 * - Prototype-less result (`__proto__`/`constructor` become ordinary own keys)
 *   and frozen: whoever receives the object cannot change what other readers see.
 *
 * - Memoized: the last `CACHE_SIZE` distinct string headers (up to `CACHE_MAX_LENGTH` chars)
 *   share one frozen result, so the plugins that read the same `Cookie` header in one
 *   request (cookie, session, csrf) and repeat visitors parse it once.
 *
 * Limitation: Fetch `Headers` (Bun) join duplicate `Cookie` headers with `, `,
 * which cannot be split safely; Node joins them with `; ` (supported).
 */
export class CookieParser {
  /** Maximum number of memoized headers (FIFO eviction). */
  static readonly CACHE_SIZE = 256
  /** Longer headers are parsed every time (bounds the memory held by the cache). */
  static readonly CACHE_MAX_LENGTH = 4096

  static readonly #empty: Readonly<Record<string, string>> = Object.freeze(Object.create(null) as Record<string, string>)
  static readonly #cache = new Map<string, Readonly<Record<string, string>>>()

  static parse(header: string | readonly string[] | undefined | null): Readonly<Record<string, string>> {
    if (!header) return CookieParser.#empty
    // List (raw Node/HTTP2 headers): same join as Node, with `; `.
    const text = typeof header === 'string' ? header : header.join('; ')
    if (text.length > CookieParser.CACHE_MAX_LENGTH) return CookieParser.#parse(text)
    const cache = CookieParser.#cache
    let cookies = cache.get(text)
    if (cookies === undefined) {
      cookies = CookieParser.#parse(text)
      if (cache.size >= CookieParser.CACHE_SIZE) cache.delete(cache.keys().next().value!)
      cache.set(text, cookies)
    }
    return cookies
  }

  static #parse(text: string): Readonly<Record<string, string>> {
    const cookies: Record<string, string> = Object.create(null)
    for (const segment of text.split(';')) {
      const eq = segment.indexOf('=')
      if (eq === -1) continue
      const name = CookieParser.#trim(segment.slice(0, eq))
      if (name === '' || name in cookies) continue
      cookies[name] = CookieParser.decode(CookieParser.#unquote(CookieParser.#trim(segment.slice(eq + 1))))
    }
    return Object.freeze(cookies)
  }

  /** `decodeURIComponent` only when there is a `%`; on `URIError` returns the input. */
  static decode(value: string): string {
    if (!value.includes('%')) return value
    try {
      return decodeURIComponent(value)
    } catch {
      return value
    }
  }

  static #unquote(value: string): string {
    return value.length >= 2 && value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value
  }

  static #trim(value: string): string {
    return value.replace(/^[ \t]+|[ \t]+$/g, '')
  }
}
