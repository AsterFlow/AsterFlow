import type { Prettify } from './utils'

/** `status -> body` map declared for a response. */
export interface Responders { [code: number]: unknown }

/** Body schema per status derived from `Responders`. */
export type BodyMap<Responder extends Responders> = {
  [S in keyof Responder]: Responder[S]
}

/** Typed response context (headers and cookies accumulated by the builder). */
export type BaseContext = {
  /** Accumulated headers. */
  header: Record<string, string>
  /** Cookies set without attributes. */
  cookies: Record<string, string>
}

/** `Context` with the headers `H` added (result of the header setters). */
export type WithHeader<Context extends BaseContext, H extends Record<string, string>> = Prettify<{
  header: Prettify<Context['header'] & H>
  cookies: Context['cookies']
}>

/** `Context` with the cookies `C` added (result of `setCookie`). */
export type WithCookie<Context extends BaseContext, C extends Record<string, string>> = Prettify<{
  header: Context['header']
  cookies: Prettify<Context['cookies'] & C>
}>

/** Constructor options of `AsterResponse`. */
export type ResponseOptions<
  RawResponder extends Responders,
  BodySchema extends BodyMap<RawResponder>,
  StatusCode extends keyof BodySchema,
  Context extends BaseContext
> = {
  /** Initial body of the response. */
  data?: BodySchema[StatusCode]
  /** Initial HTTP status. */
  code?: StatusCode
  /** Initial context (headers and cookies). */
  context?: Context
}

/**
 * Streaming body accepted by `AsterResponse.stream()`/`send()`.
 *
 * - `ReadableStream` (Web Streams);
 * - `AsyncIterable` of `Uint8Array | string` (async generators and Node's
 *   `Readable`, which is an `AsyncIterable` with `pipe`/`destroy`);
 * - `Blob` (`Bun.file()` included).
 */
export type StreamBody = ReadableStream<Uint8Array> | AsyncIterable<Uint8Array | string> | Blob

/** Body already ready for the transport, as it comes out of `serialize()`. */
export type OutgoingBody = string | Uint8Array | StreamBody | null

/**
 * View of the response before the send (final status, headers and body, with the
 * `serialize()` mixins applied). Used by plugins that rewrite the body
 * (e.g. compression) from `AsterResponse.getOutgoing()`.
 */
export interface OutgoingResponse {
  /** Final HTTP status. */
  status: number
  /** Final headers. */
  headers: Headers
  /** Final body. */
  body: OutgoingBody
}

/**
 * Default header offered by the protected `AsterResponse.defaultHeaders()` hook:
 * `[name, value]`, with the name already in lowercase (precompute it once).
 *
 * - a `string` value is written only when the response has no header of that
 *   name (headers set by the handler, `appendHeader()` lines included, win);
 * - `null` removes the header, even one the handler set (e.g. `X-Powered-By`).
 */
export type DefaultHeader = readonly [name: string, value: string | null]

/** Options of `AsterResponse.stream()`. */
export interface StreamOptions {
  /** `Content-Type`; default: `blob.type` or `application/octet-stream`. */
  contentType?: string
  /** Size in bytes, when known (becomes `Content-Length`); default: `blob.size` (> 0). */
  length?: number
  /**
   * Sends the headers without waiting for the first chunk, for a stream that may stay idle. A
   * source that fails before its first chunk then cuts the connection instead of answering 500.
   * Default: `true` for `text/event-stream`, else `false`. `Bun.serve`, and Fastify running
   * on Bun, always send the headers with the first chunk.
   */
  immediate?: boolean
}

/**
 * Typed per-response storage (`response.locals`). Plugins declare their
 * own (optional) keys through augmentation:
 * `declare module '@asterflow/response' { interface ResponseLocals { requestId?: string } }`.
 */
export interface ResponseLocals {}

/**
 * Phantom key (exists only in the type) with the `BodySchema` of an
 * `AsterResponse`: read by `ResponsePair` to tell the `undefined` of the
 * optional `body?` modifier apart from an `undefined` that is part of the body.
 */
export declare const ResponseBodyMap: unique symbol

/**
 * Intersected with the body of a status helper: no effect for a status of `BodySchema`,
 * `never` (nothing is accepted) for one that was not declared.
 */
export type DeclaredStatus<BodySchema, Status extends number> = Status extends keyof BodySchema ? unknown : never

/**
 * Body kept in the type for the status `Status`: without `Responders` declared
 * for it (`unknown`), it is the exact `Body` passed to the helper; with `Responders`
 * declared, it is the declared type (e.g. `boolean`, not the literal `true`), since
 * `Body` only served to check the argument.
 */
export type StoredBody<RawResponder extends Responders, Status extends PropertyKey, Body> =
  Status extends keyof RawResponder
    ? unknown extends RawResponder[Status] ? Body : RawResponder[Status]
    : Body

/**
 * `BodySchema` with the body of the status `Status` replaced by the stored body
 * (`StoredBody`): this is how the helpers (`success`, `notFound`, `send`, ...)
 * keep the body of each status in the type. The `Extract` only proves to the compiler
 * that the result is still a `BodyMap<RawResponder>`.
 */
export type WithBody<RawResponder extends Responders, BodySchema, Status extends PropertyKey, Body> =
  Extract<Omit<BodySchema, Status> & { [K in Status]: StoredBody<RawResponder, Status, Body> }, BodyMap<RawResponder>>

/**
 * `{ status, body }` pair of a typed response (distributes over unions).
 * The body comes from `BodySchema[Status]` (not from the optional `body?` property),
 * so a body that includes `undefined` stays `undefined`; without a body
 * (`noContent()`) stays `never`.
 * A non-literal status (e.g. a generic `AsterResponse<Responders>`, or the
 * short-circuit of a middleware with explicit generics) becomes `never`:
 * without a status there is nothing to document, and a `default` would only repeat `unknown`.
 */
export type ResponsePair<R> = R extends { getStatus(): infer S, readonly [ResponseBodyMap]?: infer BS }
  ? S extends number
    ? number extends S ? never : { status: S, body: S extends keyof BS ? BS[S] : never }
    : never
  : never
