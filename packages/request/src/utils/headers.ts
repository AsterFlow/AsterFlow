import type { IncomingHttpHeaders } from 'http'

/** Normalization of the headers of an `IncomingMessage` (Node, Express, Fastify). */
export class HeaderMap {
  /** Node headers as `Record<string, string>`: arrays become `a, b` and `undefined` is dropped. */
  static flatten(headers: IncomingHttpHeaders): Record<string, string> {
    // `for...in` without intermediate arrays. Node already lowercases the names; the
    // `toLowerCase()` stays for structural (Express/Fastify/mock) headers.
    const flat: Record<string, string> = {}
    for (const key in headers) {
      const value = headers[key]
      if (value === undefined) continue
      flat[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value
    }
    return flat
  }

  /**
   * Standard Fetch `Headers` (no Bun extensions) as `Record<string, string>`. Names are already
   * lowercase; `set-cookie` is the only one iterated once per line, and its lines become `a, b`.
   */
  static fromFetch(headers: Headers): Record<string, string> {
    const flat: Record<string, string> = {}
    headers.forEach((value, key) => {
      const previous = key === 'set-cookie' ? flat[key] : undefined
      flat[key] = previous === undefined ? value : `${previous}, ${value}`
    })
    return flat
  }

  /** Node `rawHeaders` (`[n1, v1, n2, v2...]`) as `[lowercase name, value]` pairs, without merging duplicates. */
  static pairs(raw: readonly string[]): Array<[string, string]> {
    const pairs: Array<[string, string]> = []
    for (let i = 0; i + 1 < raw.length; i += 2) pairs.push([raw[i]!.toLowerCase(), raw[i + 1]!])
    return pairs
  }

  /**
   * Splits a `Cookie` header that the Fetch API (Bun, web `Request`) joined with `', '`
   * from several lines. Heuristic: splits at `', '` followed by
   * `name=`; a cookie value containing `', name='` would be split incorrectly
   * (rare, but allowed by RFC 6265bis). The original cannot be recovered:
   * the join happens before AsterFlow sees the request.
   */
  static splitMergedCookie(value: string): string[] {
    return value.split(/, (?=[^\s;,=]+=)/)
  }
}
