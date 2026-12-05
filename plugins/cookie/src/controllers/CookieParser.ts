import { parseCookie } from 'cookie'

/**
 * `Cookie` header parser on top of `cookie` (jshttp): first duplicate wins, quotes are
 * removed and a malformed `%` keeps the raw value. The result is prototype-less and frozen.
 *
 * Memoized: the last `CACHE_SIZE` distinct headers (up to `CACHE_MAX_LENGTH` chars) share one
 * result, so the plugins that read the same header in one request (cookie, session, csrf) parse it once.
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
    return Object.freeze(Object.assign(Object.create(null) as Record<string, string>, parseCookie(text)))
  }
}
