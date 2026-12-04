import type { ServerResponse } from 'http'
import type { BaseContext, BodyMap, DeclaredStatus, DefaultHeader, OutgoingBody, ResponseBodyMap, WithBody, OutgoingResponse, ResponseLocals, Responders, ResponseOptions, StreamBody, StreamOptions, WithCookie, WithHeader } from '../types/response'
import type { HttpHeader, Prettify } from '../types/utils'
import { sniffContentType } from '../utils/sniffContentType'
import { CookieSerializer } from '../utils/CookieSerializer'
import type { CookieOptions } from '../types/cookie'
import type { ResponseClient, ToResponseOptions } from '../types/responseStream'
import { FileBody } from './FileBody'
import { ResponseStream } from './ResponseStream'
import { Outgoing } from './Outgoing'

/** Result of the base `defaultHeaders()`: no default headers. */
const NO_DEFAULT_HEADERS: readonly DefaultHeader[] = Object.freeze([])

/** Bun sends the headers of a Fetch API `Response` with its first chunk, so there is no way to send them before. */
const ON_BUN = 'Bun' in globalThis

/** A `Buffer`/`Uint8Array` body is sent as-is (raw bytes), never JSON-serialized. */
function isBinaryBody(body: unknown): body is Uint8Array {
  return body instanceof Uint8Array
}

/**
 * Global response marker (`Symbol.for` survives bundling/minification
 * and duplicated copies of the package: `Symbol.for` returns the same symbol in
 * any realm of the same process).
 *
 * The core uses it to know whether a plugin hook returned a response - the
 * `constructor.name` check breaks in minified builds (the class name
 * is renamed) and `instanceof` breaks when there are two copies of the
 * package in the dependency tree.
 */
export const ASTER_RESPONSE_MARKER = Symbol.for('asterflow.response')

/** `true` when the value is an `AsterResponse` (any copy of the package). */
export function isAsterResponse(value: unknown): value is AsterResponse {
  return typeof value === 'object' && value !== null && ASTER_RESPONSE_MARKER in value && value[ASTER_RESPONSE_MARKER] === true
}

export class AsterResponse<
  RawResponder extends Responders = Responders,
  BodySchema extends BodyMap<RawResponder> = BodyMap<RawResponder>,
  StatusCode extends keyof BodySchema = keyof BodySchema,
  Context extends BaseContext = BaseContext
> {
  /** Instance marker - see `ASTER_RESPONSE_MARKER`. */
  readonly [ASTER_RESPONSE_MARKER] = true

  protected _status: StatusCode
  body?: BodySchema[StatusCode]
  /** Type only: `status -> body` map accumulated by the helpers (see `ResponsePair`). */
  declare readonly [ResponseBodyMap]?: BodySchema
  context: Context
  /**
   * `Content-Type` that `stream()` itself chose (default, not requested by the
   * user). A later `send()` or `stream()` removes it.
   */
  protected streamContentType: string | undefined = undefined
  /** Text given to `replaceBody()`: already encoded, so a JSON response does not quote it. */
  #raw: string | undefined = undefined
  /** `StreamOptions.immediate` of the current stream, when given. */
  #immediate: boolean | undefined = undefined
  /** Response to a `HEAD` (see `asHead()`): the transports send no body. */
  protected headOnly = false
  /**
   * Repeated header lines (`appendHeader`/`appendCookie`), emitted
   * after `context.header` and `context.cookies`, without collapsing: each
   * `Set-Cookie` goes out on its own line on every adapter (RFC 6265 §4.1).
   * They stay out of `context`: a new `AsterResponse` does not inherit them.
   */
  protected headerLines: Array<[string, string]> = []
  /** Per-response storage, for plugins (see `ResponseLocals`). Not inherited by a new response. */
  readonly locals: ResponseLocals = {}
  /** Entries of `headerLines` written by `setCookie(name, value, options)`, by `(name, domain, path)`. */
  #cookieLines: Map<string, [string, string]> | undefined = undefined
  /**
   * `context` and `context.header` objects created by this response: while
   * `context` still points to them, header writes mutate them in place instead
   * of copying the whole record on every `setHeader()`. A `context` passed to the
   * constructor (or assigned from outside) is copied on the first write.
   */
  #ownContext: object | undefined = undefined
  #ownHeader: object | undefined = undefined

  /** Headers that do not accept a repeated value: `appendHeader()` replaces them (RFC 9112 §6.3). */
  static readonly FRAMING_HEADERS: ReadonlySet<string> = new Set(['content-length', 'transfer-encoding', 'host'])

  /**
   * Re-states the type of this builder after a mutating call.
   *
   * @remarks Type-state cast (`as this & R`, the only one in the class): the
   * builder mutates this same object, and class type parameters cannot change
   * in place, so the new status/body/context type is re-stated here. Narrowing
   * to the intersection never widens `this`; `R` is always an `AsterResponse`
   * over the same runtime object.
   * @returns This same instance, typed as `R`.
   */
  #retype<R>(): R {
    return this as this & R
  }

  constructor(options?: ResponseOptions<RawResponder, BodySchema, StatusCode, Context>) {
    this._status = options?.code === undefined ? 200 as StatusCode : AsterResponse.#checkStatus(options.code)
    this.body = options?.data
    this.context = options?.context ?? (({ header: {}, cookies: {} }) as Context)
  }
  
  /**
   * Sets the status code; the body type of the chain follows the new status.
   *
   * @throws {RangeError} When it is not an integer from 200 to 599: other values mean something
   * else on each runtime.
   * @remarks Status cast (`as NS & StatusCode`): `NS` is a key of the user `BodySchema`, while the stored status is typed by the class `StatusCode` parameter; narrowing to the intersection is the single, non-widening cast that bridges them.
   * @remarks Type-state: the return type is re-stated through `#retype()` (see there).
   */
  status<NS extends keyof BodySchema>(code: NS) {
    this._status = AsterResponse.#checkStatus(code) as NS & StatusCode
    return this.#retype<AsterResponse<RawResponder, BodySchema, NS, Context>>()
  }

  static #checkStatus<Code>(code: Code): Code {
    if (!Number.isInteger(code) || Number(code) < 200 || Number(code) > 599) throw new RangeError(`The response status must be an integer from 200 to 599, received ${String(code)}`)
    return code
  }

  code<NS extends keyof BodySchema>(code: NS) { return this.status(code) }
  getStatus() { return this._status }

  /**
   * Marks the response as the response to a `HEAD` (RFC 9110 §9.3.2): the
   * headers (and the `Content-Length` the `GET` would have) stay, but `toResponse()` and
   * `toServerResponse()` send no body (a streaming one is released without being read).
   * `serialize()` still returns it: a mixin of `serialize()` rewrites the same body as on the
   * `GET`, so the length is the same.
   */
  asHead(): this {
    this.headOnly = true
    return this
  }

  /** `true` after `asHead()`. */
  isHead(): boolean {
    return this.headOnly
  }

  /**
   * Sets the body. An object (or array) is sent as JSON, bytes and streams as they are and
   * the rest as text; `undefined` sends no body. Replacing a body drops what described the
   * old one: its `Content-Length`, the `Content-Type` chosen by `stream()`, and a
   * `FileBody`, which is closed.
   *
   * @remarks Type-state: the return type is re-stated through `#retype()` (see there).
   */
  send<D extends BodySchema[StatusCode]>(data: D): AsterResponse<RawResponder, WithBody<RawResponder, BodySchema, StatusCode, D>, StatusCode, Context> {
    const previous = this.body
    this.#swapBody(data)
    if (previous !== data && previous instanceof FileBody) previous.destroy()
    return this.#retype<AsterResponse<RawResponder, WithBody<RawResponder, BodySchema, StatusCode, D>, StatusCode, Context>>()
  }
  /**
   * Sets the body and `Content-Type: application/json`.
   *
   * @remarks Type-state: the return type is re-stated through `#retype()` (see there).
   */
  json<D extends BodySchema[StatusCode]>(data: D): AsterResponse<RawResponder, WithBody<RawResponder, BodySchema, StatusCode, D>, StatusCode, WithHeader<Context, { 'Content-Type': 'application/json' }>> {
    this.send(data)
    this.#putHeader('Content-Type', 'application/json')

    return this.#retype()
  }

  /**
   * Sends a raw `Buffer`/`Uint8Array` body (e.g. a file read from disk).
   * Unlike `send`/`json`, the body is written to the response exactly as
   * given - never `JSON.stringify`'d or `String()`'d - so the client
   * receives just the file's bytes, no wrapping object.
   *
   * `contentType` is optional: pass it when you already know the MIME type
   * (cheapest - skips detection entirely). Omitted, it's detected straight
   * from `data`'s leading magic bytes via `sniffContentType` - O(1)
   * relative to the payload size, it inspects at most ~12 bytes and never
   * scans the buffer. Falls back to `application/octet-stream` only if
   * nothing matches.
   */
  file(data: Uint8Array, contentType?: string): AsterResponse<RawResponder, BodySchema, StatusCode, Prettify<{
    header: Prettify<Context['header'] & { 'Content-Type': string }>
    cookies: Context['cookies']
  }>>
  /**
   * Sends a `FileBody` (already open fd, with a range): same as
   * `stream(body, { length: body.size, contentType })`. The response becomes the
   * owner of the fd: it is released at the end of the send, on client abort, on `HEAD`
   * /204/304 and also if the body is replaced by another `send()` before the send.
   * `contentType` omitted: `application/octet-stream` (or the one already set).
   */
  file(body: FileBody, contentType?: string): AsterResponse<RawResponder, BodySchema, StatusCode, Prettify<{
    header: Prettify<Context['header'] & { 'Content-Type': string }>
    cookies: Context['cookies']
  }>>
  /**
   * Implementation of the `file` overloads.
   *
   * @remarks Body cast (narrowing to `... & BodySchema[StatusCode]`): raw bytes/streams are valid bodies for every status, but the user-declared `BodySchema` cannot express that.
   * @remarks Type-state: the return type is re-stated through `#retype()` (see there).
   */
  file(data: Uint8Array | FileBody, contentType?: string) {
    if (data instanceof FileBody) return this.stream(data, { length: data.size, contentType })
    this.send(data as Uint8Array & BodySchema[StatusCode])
    this.#putHeader('Content-Type', contentType ?? sniffContentType(data) ?? 'application/octet-stream')

    return this.#retype<AsterResponse<RawResponder, BodySchema, StatusCode, WithHeader<Context, { 'Content-Type': string }>>>()
  }

  /*
   * Status helpers. In all of them, `D` is the EXACT body passed (plain generic,
   * not `const`: an array literal stays an array), kept in the type per status
   * (`WithBody`) so `RouteResponses`/OpenAPI document the response without a manual
   * `.openapi()`. With `Responders` declared, `D` must satisfy the
   * declared type of the status and the stored type becomes the declared one; a
   * helper of a status that was not declared accepts nothing, like `status()`.
   */
  /** 200 OK with the `data` body (exact type captured in `D`). */
  success<D extends BodySchema[200]>(data: D & DeclaredStatus<BodySchema, 200>) { return this.status(200).send(data) }
  /** 201 Created with the `data` body (exact type captured in `D`). */
  created<D extends BodySchema[201]>(data: D & DeclaredStatus<BodySchema, 201>) { return this.status(201).send(data) }
  /** 204 without a body. `data` is accepted only for compatibility (the transport sends no body on 204). */
  noContent<D extends BodySchema[204] = never>(data?: D) { return this.status(204).send(data as D) }
  /** 304 without a body (conditional cache: `ETag`/`If-None-Match`). The headers already set stay. */
  notModified() { return this.status(304).send(null as null & BodySchema[304]) }
  /** 413: body larger than the limit (`maxBodyBytes`); `data` captured in `D`. */
  payloadTooLarge<D extends BodySchema[413]>(data: D & DeclaredStatus<BodySchema, 413>) { return this.status(413).send(data) }
  /** 400 Bad Request with the `data` body (exact type captured in `D`). */
  badRequest<D extends BodySchema[400]>(data: D & DeclaredStatus<BodySchema, 400>) { return this.status(400).send(data) }
  /** 401 Unauthorized with the `data` body (exact type captured in `D`). */
  unauthorized<D extends BodySchema[401]>(data: D & DeclaredStatus<BodySchema, 401>) { return this.status(401).send(data) }
  /** 403 Forbidden with the `data` body (exact type captured in `D`). */
  forbidden<D extends BodySchema[403]>(data: D & DeclaredStatus<BodySchema, 403>) { return this.status(403).send(data) }
  /** 404 Not Found with the `data` body (exact type captured in `D`). */
  notFound<D extends BodySchema[404]>(data: D & DeclaredStatus<BodySchema, 404>) { return this.status(404).send(data) }
  /** 429 Too Many Requests with the `data` body (exact type captured in `D`). */
  tooManyRequests<D extends BodySchema[429]>(data: D & DeclaredStatus<BodySchema, 429>) { return this.status(429).send(data) }
  /** 422 Unprocessable Entity with the `data` body (exact type captured in `D`). */
  validationError<D extends BodySchema[422]>(data: D & DeclaredStatus<BodySchema, 422>) { return this.status(422).send(data) }
  /** 500 Internal Server Error with the `data` body (exact type captured in `D`). */
  internalServerError<D extends BodySchema[500]>(data: D & DeclaredStatus<BodySchema, 500>) { return this.status(500).send(data) }
  /** 503 Service Unavailable with the `data` body (exact type captured in `D`). */
  serviceUnavailable<D extends BodySchema[503]>(data: D & DeclaredStatus<BodySchema, 503>) { return this.status(503).send(data) }

  /**
   * Sets a header, replacing one of the same name in any casing; its name and value are
   * kept in the response type.
   *
   * @remarks Type-state: the return type is re-stated through `#retype()` (see there).
   */
  setHeader<Name extends HttpHeader, Value extends string>(
    name: Name,
    value: Value
  ) {
    if (this.streamContentType !== undefined) this.#keepType(name)
    this.#putHeader(name, value)
    return this.#retype<AsterResponse<RawResponder, BodySchema, StatusCode, WithHeader<Context, Record<Name, Value>>>>()
  }

  /**
   * Sets several headers at once (same as one `setHeader()` per entry, in order,
   * without the per-call overhead); their names and values are kept in the response type.
   *
   * @param headers - Header name -> value.
   * @returns This response.
   * @remarks Type-state: the return type is re-stated through `#retype()` (see there).
   */
  setHeaders<const H extends Record<string, string>>(headers: H) {
    for (const name of Object.keys(headers)) this.#putHeader(name, headers[name]!)
    if (this.streamContentType !== undefined) Object.keys(headers).forEach((name) => this.#keepType(name))
    return this.#retype<AsterResponse<RawResponder, BodySchema, StatusCode, WithHeader<Context, H>>>()
  }

  /**
   * Sets a cookie. Name, value and attributes are validated (`CookieSerializer`): a value
   * with spaces, quotes, commas, `;` or non-ASCII characters throws `CookieError`, so
   * `encodeURIComponent()` it first. Without `options` it is a session cookie readable by
   * scripts; pass at least `{ httpOnly: true, secure: true, sameSite: 'Lax', path: '/' }`
   * for anything sensitive.
   *
   * The last call wins per `(name, domain, path)`, with or without `options`. Another
   * `path` or `domain` is another cookie (RFC 6265 §5.3) and gets its own `Set-Cookie`.
   *
   * @throws {CookieError} For an invalid name, value or attribute.
   */
  setCookie<Name extends string, Value extends string>(name: Name, value: Value): AsterResponse<RawResponder, BodySchema, StatusCode, Prettify<{
    header: Context['header']
    cookies: Prettify<Context['cookies'] & Record<Name, Value>>
  }>>
  setCookie(name: string, value: string, options: CookieOptions): this
  /**
   * Implementation of the `setCookie` overloads. A cookie without options lives in
   * `context.cookies`, one with options in `headerLines`; never in both for the same key.
   *
   * @remarks Type-state: the return type is re-stated through `#retype()` (see there).
   */
  setCookie<Name extends string, Value extends string>(name: Name, value: Value, options?: CookieOptions): unknown {
    const line = CookieSerializer.serialize(name, value, options)
    const key = CookieSerializer.key(name, options)
    const previous = this.#cookieLines?.get(key)
    if (previous) this.headerLines = this.headerLines.filter((entry) => entry !== previous)

    if (options === undefined) {
      this.#cookieLines?.delete(key)
      this.context = { ...this.context, cookies: { ...this.context.cookies, [name]: value } }
      return this.#retype<AsterResponse<RawResponder, BodySchema, StatusCode, WithCookie<Context, Record<Name, Value>>>>()
    }
    if (key === CookieSerializer.key(name) && Object.hasOwn(this.context.cookies, name)) {
      const cookies = { ...this.context.cookies }
      delete cookies[name]
      this.context = { ...this.context, cookies }
    }
    const entry: [string, string] = ['Set-Cookie', line]
    this.headerLines.push(entry)
    this.#cookieLines ??= new Map()
    this.#cookieLines.set(key, entry)
    return this
  }

  /**
   * Streaming body: `ReadableStream`, `AsyncIterable<Uint8Array | string>`
   * (async generator, Node `Readable`) or `Blob`/`Bun.file()`. The body is never
   * buffered: `toResponse()` hands it to the `Response` and `toServerResponse()`
   * uses `pipeline` with backpressure.
   *
   * `Content-Type`: `options.contentType`, otherwise `blob.type`, otherwise the
   * `Content-Type` already set on the response, otherwise `application/octet-stream`.
   * `Content-Length`: the previous one is always removed; `options.length` applies,
   * otherwise `blob.size` when greater than zero.
   *
   * @remarks Body cast (narrowing to `... & BodySchema[StatusCode]`): raw bytes/streams are valid bodies for every status, but the user-declared `BodySchema` cannot express that.
   * @remarks Type-state: the return type is re-stated through `#retype()` (see there).
   */
  stream(source: StreamBody, options: StreamOptions = {}): AsterResponse<RawResponder, BodySchema, StatusCode, WithHeader<Context, { 'Content-Type': string }>> {
    this.send(source as StreamBody & BodySchema[StatusCode])
    this.#immediate = options.immediate
    this.#describeStream(source, options)
    return this.#retype()
  }

  /**
   * Replaces only the body, keeping status, headers and cookies: for plugins that rewrite
   * the body in `onSend` (compression). The old `Content-Length` always goes; the new one
   * comes from `options.length`. The `Content-Type` stays too, also the one that followed from the
   * old body (`application/json` for an object), unless `options.contentType` or the `type` of a
   * `Blob` gives another. Text is sent as it is, never encoded as JSON again.
   *
   * A new stream is expected to read from the previous body, so it takes it over: the
   * previous `FileBody` is not closed here, the new stream must release it when it ends or
   * is cancelled (`stream.pipeline` does). Bytes and strings close it.
   */
  replaceBody(body: StreamBody | string | Uint8Array, options: StreamOptions = {}): this {
    const inferred = this.getHeader('Content-Type') === undefined ? this.#inferType() : undefined
    if (inferred !== undefined) {
      this.#putHeader('Content-Type', inferred)
      // Not chosen by the user: a later `send()` drops it.
      this.streamContentType = inferred
    }
    if (ResponseStream.isStream(body)) {
      this.#swapBody(body as StreamBody & BodySchema[StatusCode], true)
      this.#immediate = options.immediate ?? this.#immediate
      this.#describeStream(body, options)
      return this
    }
    if (this.body instanceof FileBody) this.body.destroy()
    this.body = body as BodySchema[StatusCode]
    this.#raw = typeof body === 'string' ? body : undefined
    this.removeHeader('Content-Length')
    if (options.contentType !== undefined) {
      this.#putHeader('Content-Type', options.contentType)
      this.streamContentType = undefined
    }
    if (options.length !== undefined) this.#putHeader('Content-Length', String(options.length))
    return this
  }

  /**
   * Appends a header line without replacing the previous ones (like
   * Node's `response.appendHeader`). For `Set-Cookie`, each call becomes a
   * separate line, even with the same cookie name and different `Path`/`Domain`.
   * Other names may be joined with commas by the transport
   * (RFC 9110 §5.3). Does not change `context.header` nor `setCookie()`.
   *
   * Framing headers (`Content-Length`, `Transfer-Encoding`,
   * `Host`) cannot have repeated values (RFC 9112 §6.3): for them the
   * call is equivalent to `setHeader()` (replaces).
   *
   * Lines from `appendCookie()` go out in addition to those of `setCookie()`.
   */
  appendHeader(name: HttpHeader, value: string): this {
    if (AsterResponse.FRAMING_HEADERS.has(name.toLowerCase())) {
      this.setHeader(name, value)
      return this
    }
    this.headerLines.push([name, value])
    return this
  }

  /**
   * Adds a full `Set-Cookie` line (`sid=a; Path=/a`) as it is: not validated and never
   * replaced by `setCookie()`.
   */
  appendCookie(line: string): this {
    return this.appendHeader('Set-Cookie', line)
  }

  /** Values appended with `appendHeader()` for `name` (case-insensitive), in order. */
  getHeaderLines(name: string): string[] {
    const lower = name.toLowerCase()
    return this.headerLines.filter(([key]) => key.toLowerCase() === lower).map(([, value]) => value)
  }

  /** Value of a `context.header` header, case-insensitive. */
  getHeader(name: string): string | undefined {
    const header = this.context.header
    const lower = name.toLowerCase()
    let value: string | undefined
    // The last one, like `serialize()`: a `context` from outside may have two casings.
    for (const key of Object.keys(header)) {
      if (key === name || key.toLowerCase() === lower) value = header[key]
    }
    return value
  }

  /**
   * Removes a header from `context.header` (every casing) and the
   * `appendHeader()` lines with the same name. `context.cookies` stays.
   */
  removeHeader(name: string): this {
    const lower = name.toLowerCase()
    if (this.headerLines.length > 0 && this.headerLines.some(([key]) => key.toLowerCase() === lower)) {
      this.headerLines = this.headerLines.filter(([key]) => key.toLowerCase() !== lower)
    }
    let header: Record<string, string> | undefined
    for (const key of Object.keys(this.context.header)) {
      if (key.toLowerCase() !== lower) continue
      header ??= this.#writableHeader()
      delete header[key]
    }
    return this
  }

  /**
   * Default headers of every response, applied by `serialize()` after the
   * response headers (which win) and before the `serialize()` mixins. The base
   * returns none; plugins (e.g. helmet) wrap it with `Mixin.around('defaultHeaders')`
   * and return precomputed pairs, so no `Headers` object is touched per request.
   *
   * @param _body - Final body (`stream` bodies are read after the headers are sent).
   * @returns Pairs with lowercase names (see `DefaultHeader`).
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the parameter is the hook contract for overrides
  protected defaultHeaders(_body: OutgoingBody): readonly DefaultHeader[] {
    return NO_DEFAULT_HEADERS
  }

  /** `Content-Length` a `GET` would have; an encoded body has an unknown size. */
  static #declareLength(outgoing: Outgoing, body: string | Uint8Array): void {
    if (outgoing.has('content-length') || outgoing.has('content-encoding')) return
    outgoing.set('content-length', String(typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength))
  }

  /**
   * Final status, headers and body, as every transport sends them. Plugins read it, or wrap it
   * with `Mixin.around('serialize')`; it runs again at the send. A streaming body is the same
   * instance, unread.
   */
  serialize(): OutgoingResponse {
    // Built in one pass as a lowercase record (`Headers.set` semantics: a later casing replaces an
    // earlier one; `appendHeader()` lines are joined with `, `, except `Set-Cookie`).
    const fields: Record<string, string> = Object.create(null)
    fields['content-type'] = 'text/plain'
    const header = this.context.header
    let userContentType = false
    for (const key of Object.keys(header)) {
      const lower = key.toLowerCase()
      if (lower === 'content-type') userContentType = true
      fields[lower] = header[key]!
    }
    const cookies: string[] = []
    const jar = this.context.cookies
    // Validated again: a `context` given to the constructor never went through `setCookie()`.
    for (const name of Object.keys(jar)) cookies.push(CookieSerializer.serialize(name, jar[name]!))
    for (const [name, value] of this.headerLines) {
      const lower = name.toLowerCase()
      if (lower === 'set-cookie') cookies.push(value)
      else fields[lower] = lower in fields ? `${fields[lower]}, ${value}` : value
    }

    const status = Number(this._status)
    let body: OutgoingBody
    if (this.body === undefined || ResponseStream.isNullBodyStatus(status)) {
      // Nothing to describe: no automatic `Content-Type` (a user-defined one stays).
      if (!userContentType || fields['content-type'] === this.streamContentType) delete fields['content-type']
      body = ResponseStream.isStream(this.body) ? this.body : null
    } else if (isBinaryBody(this.body) || ResponseStream.isStream(this.body)) {
      if (!userContentType) fields['content-type'] = 'application/octet-stream'
      body = this.body
    } else if (typeof this.body === 'object') {
      // An explicit type (`application/problem+json`, a charset) describes the same JSON.
      if (!userContentType) fields['content-type'] = 'application/json'
      body = JSON.stringify(this.body) ?? null
    } else {
      body = fields['content-type'] === 'application/json' && this.body !== this.#raw ? JSON.stringify(this.body) : String(this.body)
    }

    for (const [name, value] of this.defaultHeaders(body)) {
      if (value === null) delete fields[name]
      else if (!(name in fields)) fields[name] = value
    }
    return new Outgoing(status, body, fields, cookies)
  }

  /**
   * Fetch API `Response` (Bun adapter). `options.method`: with
   * `HEAD`, a streaming body is released without being read and goes out without a body
   * (an empty stream when the size of the `GET` is unknown, so no `Content-Length` is sent).
   * `options.onStreamError`: receives the failure of a source in the middle
   * of the send (the body goes out truncated/aborted; there is no way to answer 500).
   * `options.silentStreamAbort`: aborts that send without a reason (Bun.serve
   * would print the stack again); use it only together with `onStreamError`.
   *
   * With `client` (the `AsterRequest`), a streaming body is a `Promise` that waits for the first
   * chunk: it rejects with the error of a source that fails before it, so a 500 can be answered.
   */
  toResponse(options?: ToResponseOptions): globalThis.Response
  toResponse(options: ToResponseOptions, client: ResponseClient): globalThis.Response | Promise<globalThis.Response>
  toResponse(options: ToResponseOptions = {}, client?: ResponseClient): globalThis.Response | Promise<globalThis.Response> {
    const outgoing = Outgoing.from(this.serialize())
    const { status, body } = outgoing
    const isHead = this.headOnly || options.method?.toUpperCase() === 'HEAD'
    const isStream = ResponseStream.isStream(body)
    if (!isHead && !isStream) return new globalThis.Response(body, { status, headers: outgoing.web() })
    if (!isHead && isStream && !ResponseStream.isNullBodyStatus(status)) {
      const respond = (web: ReadableStream<Uint8Array> | Blob) => new globalThis.Response(web, { status, headers: outgoing.web() })
      const abort = { silentAbort: options.silentStreamAbort }
      return client
        ? ResponseStream.open(body, client, options.onStreamError, { ...abort, immediate: !ON_BUN && this.#isImmediate(outgoing) }).then(respond)
        : respond(ResponseStream.toWeb(body, options.onStreamError, abort))
    }

    // No body, with the `Content-Length` the GET would have (RFC 9110 §9.3.2).
    this.#release(body)
    if (!isStream && body !== null) AsterResponse.#declareLength(outgoing, body)
    return new globalThis.Response(this.#hasUnknownLength(outgoing) ? AsterResponse.#emptyStream() : null, { status, headers: outgoing.web() })
  }

  /** Whether the `GET` has a body whose size is not declared (a stream, an encoded body). */
  #hasUnknownLength(outgoing: Outgoing): boolean {
    return this.body !== undefined && !ResponseStream.isNullBodyStatus(outgoing.status) && !outgoing.has('content-length')
  }

  /** `Bun.serve` answers a `null` body with `Content-Length: 0`, which says that the resource is empty; a stream declares nothing. */
  static #emptyStream(): ReadableStream<Uint8Array> {
    return new ReadableStream({ start: (controller) => controller.close() })
  }

  /**
   * Writes to Node's `ServerResponse`. Plain bodies: synchronous, as always.
   * Streaming body: returns a `Promise` that resolves at the end of the send. The headers go
   * out with the first chunk: a source that fails before it (a missing file, a query that is
   * refused) rejects with its own error, with nothing sent, and the adapter answers the standard
   * 500. After it, a failure or a client that left rejects with `ResponseStreamError`.
   */
  toServerResponse(output: ServerResponse): void | Promise<void> {
    const outgoing = Outgoing.from(this.serialize())
    const { status, body } = outgoing
    const isHead = this.headOnly || output.req?.method === 'HEAD'
    const writeHead = () => {
      // A Set-Cookie already set on the `ServerResponse` (by the code that owns it) is kept before ours.
      const existing = output.getHeader?.('set-cookie')
      const previous = existing === undefined ? [] : Array.isArray(existing) ? existing : [String(existing)]
      // Plain record straight to `writeHead` (no `Headers` round trip unless a plugin read it).
      output.writeHead(status, outgoing.node(previous))
    }

    if (!ResponseStream.isStream(body)) {
      // `writeHead()` fixes the headers before Node knows the size: an empty body would be sent chunked.
      if (body !== null ? isHead : !isHead && !ResponseStream.isNullBodyStatus(status)) AsterResponse.#declareLength(outgoing, body ?? '')
      writeHead()
      if (isHead) this.#release(body)
      // Explicit HEAD: no body at all, even if the `ServerResponse` is fake/custom.
      if (isHead || body === null) output.end()
      else output.end(body)
      return
    }
    if (ResponseStream.isNullBodyStatus(status) || isHead) {
      writeHead()
      output.end()
      this.#release(body)
      return
    }

    if (!this.#isImmediate(outgoing)) return ResponseStream.pipe(body, output, writeHead)
    return ResponseStream.pipe(body, output, () => {
      writeHead()
      output.flushHeaders()
    }, true)
  }

  /**
   * Releases a body that is not sent. A `serialize()` mixin may have wrapped the stream of this
   * response, and a wrapper that never started does not close its source: both are released.
   * Nothing waits for it: a source that never finishes closing would hold the request open.
   *
   * @param body - Body returned by `serialize()`.
   */
  #release(body: OutgoingBody): void {
    const own: unknown = this.body
    if (ResponseStream.isStream(body)) void ResponseStream.discard(body)
    if (own !== body && ResponseStream.isStream(own)) void ResponseStream.discard(own)
  }

  /** Whether the headers leave before the first chunk (`StreamOptions.immediate`). */
  #isImmediate(outgoing: Outgoing): boolean {
    return this.#immediate ?? outgoing.headers.get('content-type')?.startsWith('text/event-stream') ?? false
  }

  /**
   * Sets the body and removes the headers that described the previous one.
   *
   * @param next - New body.
   * @param rewritten - It is the previous body in another form: its automatic `Content-Type` stays.
   */
  #swapBody(next: BodySchema[StatusCode], rewritten = false): void {
    if (this.body !== undefined && this.body !== next) {
      this.removeHeader('Content-Length')
      if (this.streamContentType !== undefined && !rewritten) {
        if (this.getHeader('Content-Type') === this.streamContentType) this.removeHeader('Content-Type')
        this.streamContentType = undefined
      }
    }
    this.body = next
    this.#raw = undefined
  }

  /** `Content-Type` the current body has without the header; `undefined` without a body. */
  #inferType(): string | undefined {
    if (this.body === undefined) return undefined
    if (isBinaryBody(this.body) || ResponseStream.isStream(this.body)) return 'application/octet-stream'
    return typeof this.body === 'object' ? 'application/json' : 'text/plain'
  }

  /** `Content-Type` and `Content-Length` of a streaming body (see `stream()`). */
  #describeStream(source: StreamBody, options: StreamOptions): void {
    const blob = source instanceof Blob ? source : undefined
    const length = options.length ?? (blob && blob.size > 0 ? blob.size : undefined)
    const existing = this.getHeader('Content-Type')
    const contentType = options.contentType ?? (blob?.type || existing) ?? 'application/octet-stream'
    // Default chosen here (not by the user): a later plain `send()` drops it.
    const automatic = options.contentType === undefined && (existing === undefined || existing === this.streamContentType)
    this.streamContentType = automatic ? contentType : undefined

    this.#putHeader('Content-Type', contentType)
    if (length === undefined) this.removeHeader('Content-Length')
    else this.#putHeader('Content-Length', String(length))
  }

  /** A `Content-Type` the user sets is no longer automatic, even with the same value. */
  #keepType(name: string): void {
    if (name.toLowerCase() === 'content-type') this.streamContentType = undefined
  }

  /** Writes a header, dropping the same name in another casing. */
  #putHeader(name: string, value: string): void {
    const header = this.#writableHeader()
    if (!Object.hasOwn(header, name)) AsterResponse.#dropCasings(header, name)
    header[name] = value
  }

  /** Deletes `name` from the record in whatever casing it has. */
  static #dropCasings(header: Record<string, string>, name: string): void {
    let lower: string | undefined
    for (const key in header) {
      if (key.length === name.length && key.toLowerCase() === (lower ??= name.toLowerCase())) delete header[key]
    }
  }

  /**
   * `context.header`, ready to be mutated in place: copied (with `context`) the
   * first time, or whenever `context` was replaced from outside.
   *
   * @returns The header record owned by this response.
   */
  #writableHeader(): Record<string, string> {
    if (this.context !== this.#ownContext || this.context.header !== this.#ownHeader) {
      const header: Record<string, string> = {}
      for (const name of Object.keys(this.context.header)) {
        AsterResponse.#dropCasings(header, name)
        header[name] = this.context.header[name]!
      }
      this.context = { ...this.context, header }
      this.#ownContext = this.context
      this.#ownHeader = header
    }
    return this.context.header
  }

  static create<RawResponder extends Responders>() {
    return new AsterResponse<RawResponder, BodyMap<RawResponder>, keyof BodyMap<RawResponder>, BaseContext>
  }
}