import type { OutgoingHttpHeaders } from 'http'
import type { OutgoingBody, OutgoingResponse } from '../types/response'

/**
 * A serialized response: final status, headers and body.
 *
 * The headers stay a plain lowercase record, which the transports send directly, until someone
 * reads or assigns `headers`: building a `Headers` is slow on Node. From then on the `Headers`
 * is the only source. `has()`, `get()` and `set()` never build it.
 *
 * @internal Shared with the official plugins.
 */
export class Outgoing implements OutgoingResponse {
  /** Shared by every instance. An own property, unlike a class getter, so `{ ...outgoing }` carries the `Headers`. */
  static readonly #lazy: PropertyDescriptor & ThisType<Outgoing> = {
    enumerable: true,
    configurable: true,
    get(): Headers {
      if (this.#headers) return this.#headers
      this.#headers = new Headers(this.#fields)
      for (const line of this.#cookies) this.#headers.append('set-cookie', line)
      return this.#headers
    },
    set(value: Headers) {
      this.#headers = value
    }
  }

  status: number
  body: OutgoingBody
  declare headers: Headers
  readonly #fields: Record<string, string>
  readonly #cookies: readonly string[]
  #headers: Headers | undefined = undefined

  /**
   * @param fields - Lowercase names (null prototype), without `set-cookie`. Owned by this object.
   * @param cookies - `Set-Cookie` lines, never joined (RFC 6265 §3).
   */
  constructor(status: number, body: OutgoingBody, fields: Record<string, string>, cookies: readonly string[]) {
    this.status = status
    this.body = body
    this.#fields = fields
    this.#cookies = cookies
    Object.defineProperty(this, 'headers', Outgoing.#lazy)
  }

  /** The result of `serialize()` as an `Outgoing`: a mixin may return a plain copy (`{ ...outgoing, body }`). */
  static from(outgoing: OutgoingResponse): Outgoing {
    if (outgoing instanceof Outgoing) return outgoing
    const copy = new Outgoing(outgoing.status, outgoing.body, {}, [])
    copy.headers = outgoing.headers
    return copy
  }

  /** Whether the header `lower` (a lowercase name) is present. */
  has(lower: string): boolean {
    return this.#headers ? this.#headers.has(lower) : lower in this.#fields
  }

  /** Value of the header `lower` (a lowercase name, never `set-cookie`), as `Headers.get()` returns it. */
  get(lower: string): string | null {
    if (this.#headers) return this.#headers.get(lower)
    return lower in this.#fields ? String(this.#fields[lower]).trim() : null
  }

  /** Replaces the header `lower` (a lowercase name, never `set-cookie`). */
  set(lower: string, value: string): void {
    if (this.#headers) this.#headers.set(lower, value)
    else this.#fields[lower] = value
  }

  /** Headers for the init of a Fetch `Response`. */
  web(): Headers | Record<string, string> | Array<[string, string]> {
    if (this.#headers) return this.#headers
    if (this.#cookies.length === 0) return this.#fields
    const pairs: Array<[string, string]> = []
    for (const name in this.#fields) pairs.push([name, this.#fields[name]!])
    for (const line of this.#cookies) pairs.push(['set-cookie', line])
    return pairs
  }

  /** Headers for Node's `writeHead`, with the `previous` `Set-Cookie` lines of the `ServerResponse` first. */
  node(previous: readonly string[]): OutgoingHttpHeaders {
    const result: OutgoingHttpHeaders = this.#headers ? {} : this.#fields
    const cookies = this.#headers?.getSetCookie() ?? this.#cookies
    for (const [name, value] of this.#headers ?? []) {
      // Iteration yields each `set-cookie` separately; `getSetCookie()` keeps them all.
      if (name !== 'set-cookie') result[name] = value
    }
    if (previous.length + cookies.length > 0) result['set-cookie'] = [...previous, ...cookies]
    return result
  }
}
