import type { Runtime } from './runtime'
import type { Analyze } from 'url-ast'
import type { Request as ERequest } from 'express'
import type { FastifyRequest as FRequest } from 'fastify'
import type { IncomingMessage } from 'http'
import type { AsterRequest, Request as ExtendedRequest } from '../controllers/Request'

/** Native request object of each runtime, indexed by `Runtime`. */
export interface RequestType {
  /** Fetch API `Request` (Bun). */
  [Runtime.Bun]: Request,
  /** Express `Request`. */
  [Runtime.Express]: ERequest,
  /** Fastify `FastifyRequest`. */
  [Runtime.Fastify]: FRequest,
  /** Node `IncomingMessage`. */
  [Runtime.Node]: IncomingMessage
}

/** Contract each runtime adapter implements to feed the `AsterRequest`. */
export interface RequestAbstract {
  /** Reads the body and parses it by `Content-Type`. */
  getBody(options?: BaseBodyOptions): Promise<unknown> | unknown

  /**
   * Return all headers as a Record<string, string>, joining multiple values with commas.
   */
  getHeaders(): Record<string, string>

  /**
   * Returns the HTTP method of the request (GET, POST, etc.).
   */
  getMethod(): string

  /**
   * Request target: the path WITH the query string (`/users?page=2`).
   * Use `AsterRequest.getPath()`/`getSearch()`/`getQuery()` for the parts.
   */
  getPathname(): string

  /**
   * Raw request body as a Web stream, without parsing. Optional: adapters
   * that cannot stream (or custom bases) omit it. `null` when the body was
   * already consumed (by a framework parser) or there is nothing to read.
   */
  getBodyStream?(): ReadableStream<Uint8Array> | null

  /**
   * Address of the connected peer (socket). Never reads `X-Forwarded-For`:
   * trust-proxy policy belongs to plugins. Fastify returns `request.ip`,
   * which honours Fastify's own `trustProxy` option.
   */
  getIp?(): string | undefined

  /**
   * Scheme of the connection that reached this server (`'https'` on a TLS
   * socket). Never reads proxy headers. Optional: `AsterRequest.getOrigin()`
   * falls back to `'http'`.
   */
  getProtocol?(): 'http' | 'https'

  /**
   * Signal aborted when the client disconnects before the response finishes.
   * Optional: `AsterRequest.signal` falls back to a never-aborting signal.
   */
  getSignal?(): AbortSignal

  /**
   * Header lines exactly as received, as `[name, value]` pairs (names
   * lower-cased), keeping duplicates separate. Optional: Node, Express and
   * Fastify read `rawHeaders`; Fetch/Bun cannot (the `Headers` object already
   * merged duplicates), so `AsterRequest.getRawHeaders()` falls back to `getHeaders()`.
   */
  getRawHeaders?(): Array<[string, string]>

  /**
   * Size in bytes of the body read by `getBody()`, once it settled
   * (`undefined` before that, or when unknown, e.g. a JSON object already
   * parsed by Express/Fastify). Optional: `AsterRequest.getBody({ maxBytes })`
   * compares it against the per-call limit without re-reading the body.
   */
  getBodySize?(): number | undefined
}

/** Options passed by `AsterRequest` to `RequestAbstract.getBody()`. */
export interface BaseBodyOptions {
  /**
   * Limit of this read in bytes, instead of `maxBodyBytes`. A base that ignores it is
   * still checked through `getBodySize()`.
   */
  limit?: number
}

/** Options of `AsterRequest.getBody(options)`. */
export interface GetBodyOptions {
  /** Limit of this call in bytes. It never raises `maxBodyBytes`. */
  maxBytes?: number
}

/** Options of `AsterRequest.getBodyStream(options)`. */
export interface GetBodyStreamOptions {
  /** Limit of this stream in bytes, instead of `maxBodyBytes`; `Infinity` for none. */
  maxBytes?: number
}

/** The part of `Bun.Server` used by `createBunRequest()`. */
export interface BunServerAddress {
  requestIP(request: Request): { address: string } | null
}

/** Options of `AsterRequest.getOrigin(options)`. */
export interface GetOriginOptions {
  /** Trusts `Forwarded`/`X-Forwarded-*` (only behind a proxy that rewrites them). */
  trustProxy?: boolean
  /** Default protocol, instead of the one detected on the socket. */
  protocol?: 'http' | 'https'
}

/**
 * Typed per-request storage (`request.locals`). Plugins declare their
 * own (optional) keys through augmentation:
 * `declare module '@asterflow/request' { interface RequestLocals { session?: Session } }`.
 */
export interface RequestLocals {}

/** Body read state: memoized `getBody()` or delivered `getBodyStream()`. */
export type BodyState = 'unread' | 'reading' | 'read' | 'streamed'

/**
 * `AsterRequest` of any runtime: the type of `HookArgs.request`. Plugins
 * should type parameters with it (rather than `AsterRequest`, which is Node by
 * default) to receive the hook request without a cast.
 */
export type AnyAsterRequest = AsterRequest<Runtime>

/** Signature of the constructor exported as `Request` (alias of `AsterRequest`). */
export interface RequestConstructor {
  new <Drive extends Runtime = Runtime.Node>(request: RequestType[Drive], base: RequestAbstract): ExtendedRequest<Drive, {}>
}

/**
 * Parsed URL of a request (`AsterRequest.url`): the plain analyzer the request
 * starts with, or the one bound to the matched route template that the core
 * assigns after routing (see `Match` of `@asterflow/router`).
 */
export type RequestUrl = Analyze<string> | Analyze<string, Analyze<string>>

/** Limits of a request (`AsterRequest.limits`). `undefined` keeps the default. */
export interface RequestLimits {
  /** Largest body in bytes. Default: `DEFAULT_MAX_BODY_BYTES` (1 MiB); `Infinity`: no limit. */
  readonly maxBodyBytes?: number | undefined
  /** Longest time (ms) `getBody()` waits for the body. Default: 30 s; `Infinity`: no deadline. */
  readonly bodyTimeoutMs?: number | undefined
  /**
   * Bytes of an upload over the limit still read and discarded before it is cut.
   * Default: 64 KiB on Node, Express and Fastify; 0 on Bun.
   */
  readonly drainCap?: number | undefined
  /** Longest time (ms) of that discarding. Default: 1 s. */
  readonly drainTimeoutMs?: number | undefined
  /** Default of `getOrigin({ trustProxy })`. */
  readonly trustProxy?: boolean | undefined
}
