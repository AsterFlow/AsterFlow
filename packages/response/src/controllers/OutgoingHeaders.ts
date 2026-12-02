import type { OutgoingHttpHeaders } from 'http'
import type { OutgoingBody, OutgoingResponse } from '../types/response'

/** Header state of a serialized response, kept as plain data until someone reads `outgoing.headers`. */
interface HeaderFields {
  /** Lowercase name -> value (repeated names already joined with `, `). Null prototype. */
  readonly fields: Record<string, string>
  /** `Set-Cookie` lines, in order (never joined, RFC 6265 §3). */
  readonly cookies: readonly string[]
  /** `Headers` built on the first read of `outgoing.headers`, or the one a mixin assigned. */
  headers: Headers | undefined
}

const STATE = Symbol('asterflow.response.outgoingHeaders')

/** `OutgoingResponse` created by `OutgoingHeaders.create()`. */
type LazyOutgoing = OutgoingResponse & { readonly [STATE]?: HeaderFields }

/**
 * Lazy `OutgoingResponse.headers`. Plugins that only inspect a few headers of
 * `response.getOutgoing()` read them with `has()`/`get()`, which never build the `Headers`.
 *
 * `serialize()` builds the headers as a plain lowercase record in one pass. The
 * `Headers` object (slow on Node, where it is undici's JS implementation) is only
 * built when a plugin reads `outgoing.headers`; otherwise the transports use the
 * record directly (`writeHead` on Node, the `Response` init on Bun).
 *
 * A spread copy (`{ ...outgoing }`) reads the getter, so the copy carries a real
 * `Headers` and the shared state is marked as materialized: every reader then
 * goes through `outgoing.headers`, never through stale fields.
 *
 * @internal Shared with the official plugins.
 */
export class OutgoingHeaders {
  /**
   * Creates the outgoing response.
   *
   * @param status - Final status.
   * @param body - Final body.
   * @param fields - Lowercase header record (null prototype), owned by the result.
   * @param cookies - `Set-Cookie` lines, owned by the result.
   * @returns An `OutgoingResponse` whose `headers` is built on first access.
   */
  static create(status: number, body: OutgoingBody, fields: Record<string, string>, cookies: readonly string[]): OutgoingResponse {
    const state: HeaderFields = { fields, cookies, headers: undefined }
    const outgoing: LazyOutgoing = {
      status,
      body,
      [STATE]: state,
      get headers(): Headers {
        return state.headers ??= OutgoingHeaders.#build(state)
      },
      set headers(value: Headers) {
        state.headers = value
      }
    }
    return outgoing
  }

  /**
   * Header record not yet turned into `Headers`.
   *
   * @param outgoing - A serialized response.
   * @returns The pending state, or `undefined` when `outgoing.headers` must be used.
   */
  static #pending(outgoing: OutgoingResponse): HeaderFields | undefined {
    const state = (outgoing as LazyOutgoing)[STATE]
    return state !== undefined && state.headers === undefined ? state : undefined
  }

  /**
   * Whether the response has the header.
   *
   * @param outgoing - A serialized response.
   * @param lower - Header name, in lowercase.
   * @returns `true` when present.
   */
  static has(outgoing: OutgoingResponse, lower: string): boolean {
    const state = OutgoingHeaders.#pending(outgoing)
    return state ? lower in state.fields : outgoing.headers.has(lower)
  }

  /**
   * Value of a header as `Headers.get()` returns it, without building the `Headers`.
   *
   * @param outgoing - A serialized response.
   * @param lower - Header name, in lowercase (never `set-cookie`).
   * @returns The value without surrounding whitespace, or `null` when absent.
   */
  static get(outgoing: OutgoingResponse, lower: string): string | null {
    const state = OutgoingHeaders.#pending(outgoing)
    if (!state) return outgoing.headers.get(lower)
    return lower in state.fields ? String(state.fields[lower]).trim() : null
  }

  /**
   * Sets (replaces) a header.
   *
   * @param outgoing - A serialized response.
   * @param lower - Header name, in lowercase (never `set-cookie`).
   * @param value - Header value.
   */
  static set(outgoing: OutgoingResponse, lower: string, value: string): void {
    const state = OutgoingHeaders.#pending(outgoing)
    if (state) state.fields[lower] = value
    else outgoing.headers.set(lower, value)
  }

  /**
   * Headers for a Fetch `Response` init: the record itself when nothing read
   * `outgoing.headers` (no intermediate `Headers` object), otherwise the `Headers`.
   *
   * @param outgoing - A serialized response.
   * @returns A `Headers` init.
   */
  static toInit(outgoing: OutgoingResponse): Headers | Record<string, string> | Array<[string, string]> {
    const state = OutgoingHeaders.#pending(outgoing)
    if (!state) return outgoing.headers
    if (state.cookies.length === 0) return state.fields
    const pairs: Array<[string, string]> = []
    for (const name in state.fields) pairs.push([name, state.fields[name]!])
    for (const line of state.cookies) pairs.push(['set-cookie', line])
    return pairs
  }

  /**
   * Headers for Node's `writeHead`, in a single pass. `Set-Cookie` goes out as a
   * list, after the `previous` lines already set on the `ServerResponse`.
   *
   * @param outgoing - A serialized response.
   * @param previous - `Set-Cookie` lines already on the `ServerResponse`.
   * @returns The headers object for `writeHead`.
   */
  static toNode(outgoing: OutgoingResponse, previous: readonly string[]): OutgoingHttpHeaders {
    const state = OutgoingHeaders.#pending(outgoing)
    let result: OutgoingHttpHeaders
    let cookies: readonly string[]
    if (state) {
      result = state.fields
      cookies = state.cookies
    } else {
      result = {}
      for (const [name, value] of outgoing.headers) {
        // Iteration yields each `set-cookie` separately; `getSetCookie()` below keeps them all.
        if (name !== 'set-cookie') result[name] = value
      }
      cookies = outgoing.headers.getSetCookie()
    }
    if (previous.length + cookies.length > 0) result['set-cookie'] = [...previous, ...cookies]
    return result
  }

  /**
   * Builds the `Headers` object from the record.
   *
   * @param state - Pending state.
   * @returns The `Headers`.
   */
  static #build(state: HeaderFields): Headers {
    const headers = new Headers(state.fields)
    for (const line of state.cookies) headers.append('set-cookie', line)
    return headers
  }
}
