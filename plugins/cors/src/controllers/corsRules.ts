import type { CorsLogger, CorsOptions, CorsRequest } from '../types/cors'
import type { OriginRule } from '../types/corsPolicy'

/** RFC 9110 §5.6.2 `token`. */
export const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/

/** `'null'` or a serialized origin (RFC 6454 §6.2): what `URL` serializes back to the same string. */
export function serialized(origin: string): boolean {
  if (origin === 'null') return true
  try {
    return new URL(origin).origin === origin
  } catch {
    return false
  }
}

/** Origin option -> rule; risky entries add a warning. */
export function origins(origin: CorsOptions['origin'], warnings: string[]): OriginRule {
  if (origin === true) return { kind: 'reflect' }
  if (origin === '*') return { kind: 'any' }
  if (typeof origin === 'function') return { kind: 'matcher', matcher: origin }
  const entries: readonly unknown[] = Array.isArray(origin) ? origin : [origin]
  if (entries.length === 0) throw new TypeError('cors: "origin" must not be an empty list')
  const exact = new Set<string>()
  const patterns: RegExp[] = []
  for (const entry of entries) {
    if (entry instanceof RegExp) {
      if (!entry.source.startsWith('^') || !entry.source.endsWith('$')) warnings.push(`origin ${String(entry)} is not anchored with ^ and $ and may match unintended origins`)
      // No `g`/`y`: `lastIndex` would make repeated tests alternate.
      patterns.push(new RegExp(entry.source, entry.flags.replace(/[gy]/g, '')))
    } else if (entry === 'null') {
      warnings.push('origin "null" is allowed; it can be sent by sandboxed iframes and file: pages controlled by anyone')
      exact.add(entry)
    } else if (typeof entry === 'string') {
      const url = URL.parse(entry)
      if (!url) throw new TypeError(`cors: invalid origin "${entry}"; expected a serialized origin such as "https://example.com"`)
      if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash || entry.includes('#') || url.username || url.password) {
        throw new TypeError(`cors: invalid origin "${entry}"; an origin has no path, query, fragment or credentials`)
      }
      exact.add(`${url.protocol}//${url.host}`)
    } else {
      throw new TypeError(`cors: invalid origin entry ${String(entry)}; expected a string, RegExp, true or a function`)
    }
  }
  return { kind: 'list', exact, patterns }
}

/** Valid RFC 9110 tokens without surrounding spaces; the list must be an array. */
export function tokens(option: string, values: readonly string[]): string[] {
  if (!Array.isArray(values)) throw new TypeError(`cors: "${option}" must be an array of strings`)
  return values.map((value) => {
    const token = typeof value === 'string' ? value.trim() : ''
    if (!TOKEN.test(token)) throw new TypeError(`cors: invalid ${option} entry ${JSON.stringify(value)}`)
    return token
  })
}

/** `Access-Control-Allow-Origin` for `origin`, or `null`. A matcher that throws or rejects refuses (and is logged). */
export function allow(rule: OriginRule, origin: string | undefined, request: CorsRequest, logger: CorsLogger | undefined): string | null | Promise<string | null> {
  if (origin === undefined || !serialized(origin)) return null
  if (rule.kind === 'any') return '*'
  if (rule.kind === 'reflect') return origin
  if (rule.kind === 'list') return rule.exact.has(origin) || rule.patterns.some((pattern) => pattern.test(origin)) ? origin : null
  const fail = (error: unknown) => {
    logger?.error('CORS origin matcher failed; origin denied', error, { Origin: origin })
    return null
  }
  try {
    const result: unknown = rule.matcher(origin, request)
    if (typeof (result as PromiseLike<boolean> | null)?.then !== 'function') return result === true ? origin : null
    return Promise.resolve(result).then((value) => value === true ? origin : null, fail)
  } catch (error) {
    return fail(error)
  }
}
