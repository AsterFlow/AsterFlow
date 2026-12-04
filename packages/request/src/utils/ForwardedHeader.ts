/**
 * Reads the proxy headers used by `AsterRequest.getOrigin()`:
 * `Forwarded` (RFC 7239, with quoted-string) and validates `host[:port]`.
 */
export const ForwardedHeader = {
  /**
   * `key=value` pairs of the first `Forwarded` element (lowercase keys;
   * the first occurrence of each key wins). Honors quoted-strings
   * (`host="a,b"`, escaped `\"`), so `,`/`;` inside quotes
   * do not cut the value.
   */
  first(header: string): Map<string, string> {
    const pairs = new Map<string, string>()
    const n = header.length
    let i = 0
    while (i < n) {
      while (i < n && (header[i] === ' ' || header[i] === '\t' || header[i] === ';')) i++
      if (i >= n || header[i] === ',') break
      let k = i
      while (k < n && header[k] !== '=' && header[k] !== ';' && header[k] !== ',') k++
      const key = header.slice(i, k).trim().toLowerCase()
      i = k
      if (header[k] !== '=') continue
      i++
      let value = ''
      if (header[i] === '"') {
        i++
        while (i < n && header[i] !== '"') {
          if (header[i] === '\\' && i + 1 < n) i++
          value += header[i]
          i++
        }
        i++
      } else {
        let end = i
        while (end < n && header[end] !== ';' && header[end] !== ',') end++
        value = header.slice(i, end).trim()
        i = end
      }
      if (key && !pairs.has(key)) pairs.set(key, value)
    }
    return pairs
  },

  /**
   * `true` for a `host[:port]` acceptable in an origin: hostname/IPv4
   * (`[a-z0-9.-_]`), bracketed IPv6, and an optional port of up to 5 digits.
   * Allowlist: quotes, `<`, spaces, control characters, `@`, `/` etc. fail.
   */
  isHost(host: string): boolean {
    return /^(?:[a-z0-9._-]+|\[[0-9a-f:.]+\])(?::\d{1,5})?$/i.test(host)
  },

  /** First value of a comma-separated list (`X-Forwarded-*`), or `undefined`. */
  firstValue(value: string | undefined): string | undefined {
    return value?.split(',')[0]?.trim() || undefined
  }
}
