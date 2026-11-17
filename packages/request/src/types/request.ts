import type { Runtime } from '@asterflow/adapter'
import type { Request as ERequest } from 'express'
import type { FastifyRequest as FRequest } from 'fastify'
import { IncomingMessage } from 'http'

export interface RequestType {
  [Runtime.Bun]: Request,
  [Runtime.Express]: ERequest,
  [Runtime.Fastify]: FRequest,
  [Runtime.Node]: IncomingMessage
}

export interface RequestAbstract {
  /*
   * Read and parse the request body.
   * Supports JSON and application/x-www-form-urlencoded.
   */
  getBody(options?: BaseBodyOptions): Promise<unknown> | unknown

  /*
   * Return all headers as a Record<string, string>, joining multiple values with commas.
   */
  getHeaders(): Record<string, string>

  /*
   * Returns the HTTP method of the request (GET, POST, etc.).
   */
  getMethod(): string

  /*
   * Request target: the path WITH the query string (`/users?page=2`).
   * Use `AsterRequest.getPath()`/`getSearch()`/`getQuery()` for the parts.
   */
  getPathname(): string

  /*
   * Raw request body as a Web stream, without parsing. Optional: adapters
   * that cannot stream (or custom bases) omit it. `null` when the body was
   * already consumed (by a framework parser) or there is nothing to read.
   */
  getBodyStream?(): ReadableStream<Uint8Array> | null

  /*
   * Address of the connected peer (socket). Never reads `X-Forwarded-For`:
   * trust-proxy policy belongs to plugins. Fastify returns `request.ip`,
   * which honours Fastify's own `trustProxy` option.
   */
  getIp?(): string | undefined

  /*
   * Scheme of the connection that reached this server (`'https'` on a TLS
   * socket). Never reads proxy headers. Optional: `AsterRequest.getOrigin()`
   * falls back to `'http'`.
   */
  getProtocol?(): 'http' | 'https'

  /*
   * Signal aborted when the client disconnects before the response finishes.
   * Optional: `AsterRequest.signal` falls back to a never-aborting signal.
   */
  getSignal?(): AbortSignal

  /*
   * Header lines exactly as received, as `[name, value]` pairs (names
   * lower-cased), keeping duplicates separate. Optional: Node, Express and
   * Fastify read `rawHeaders`; Fetch/Bun cannot (the `Headers` object already
   * merged duplicates), so `AsterRequest.getRawHeaders()` falls back to `getHeaders()`.
   */
  getRawHeaders?(): Array<[string, string]>

  /*
   * Size in bytes of the body read by `getBody()`, once it settled
   * (`undefined` before that, or when unknown, e.g. a JSON object already
   * parsed by Express/Fastify). Optional: `AsterRequest.getBody({ maxBytes })`
   * compares it against the per-call limit without re-reading the body.
   */
  getBodySize?(): number | undefined
}

/**
 * Opções passadas por `AsterRequest` a `RequestAbstract.getBody()`.
 * `limit`: limite desta leitura em bytes, no lugar de `maxBodyBytes`. Deve ser
 * lido na chamada (o `AsterRequest` não altera mais `maxBodyBytes` para isso).
 * Bases que o ignoram leem com `maxBodyBytes`; `AsterRequest` ainda confere o
 * tamanho lido (`getBodySize()`).
 */
export interface BaseBodyOptions {
  limit?: number
}

/** Opções de `AsterRequest.getBody(options)`. */
export interface GetBodyOptions {
  /**
   * Limite desta leitura (bytes), menor que `maxBodyBytes`. Nunca aumenta o
   * limite global: vale `min(maxBytes, maxBodyBytes)`. Uma falha causada só
   * por ele não é memoizada nem afeta outros chamadores (ver `getBody()`).
   */
  maxBytes?: number
}

/**
 * Armazenamento tipado por pedido (`request.locals`). Plugins declaram as
 * próprias chaves (opcionais) por augmentation:
 * `declare module '@asterflow/request' { interface RequestLocals { session?: Session } }`.
 */
export interface RequestLocals {}

/** Estado de leitura do corpo: `getBody()` memoizado ou `getBodyStream()` entregue. */
export type BodyState = 'unread' | 'reading' | 'read' | 'streamed'
