import type { Runtime } from '@asterflow/adapter'
import type { AsterRequest } from '@asterflow/request'
import type { AnySchema, InferSchema } from '@asterflow/router'
import type { WebSocketConnection } from '../controllers/WebSocketConnection'

/** HTTP upgrade request seen by the plugin (any runtime). */
export type WebSocketRequest = AsterRequest<Runtime>

/**
 * Result of `conn.send()`: `sent` (handed to the socket), `queued` (accepted,
 * but the output buffer is full), `dropped` (dropped by backpressure)
 * or `closed` (the socket is not open).
 */
export type WebSocketSendStatus = 'sent' | 'queued' | 'dropped' | 'closed'

/** Data accepted by `send()`: text, binary or a value serialized as JSON. */
export type WebSocketOutgoing = string | Uint8Array | ArrayBuffer | object | number | boolean | null

/**
 * `Origin` policy (protection against CSWSH): list of exact origins
 * (`https://app.example.com`; `'null'` only passes if listed) or a predicate.
 * Without `Origin`, `allowMissingOrigin` applies before any policy: the
 * predicate is only called with a present origin. The upgrader always passes the
 * request; `request` is only `undefined` in direct calls to
 * `WebSocketHandshake.checkOrigin` without it.
 */
export type WebSocketOriginPolicy =
  | readonly string[]
  | ((origin: string, request: WebSocketRequest | undefined) => boolean)

/** Configuration of the WebSocket plugin (`.config(...)`); defaults in `DEFAULT_CONFIG`. */
export interface WebSocketConfig {
  /**
   * Accepted origins. Without a list: only the same origin, comparing only the host
   * of the `Origin` with the `Host` (the scheme is ignored: `https` x `wss`).
   */
  origins?: WebSocketOriginPolicy
  /** Accepts clients without `Origin` (non-browser clients). Default `true`. */
  allowMissingOrigin: boolean
  /**
   * Behind a proxy (TLS terminated there), the same-origin check uses the
   * first `X-Forwarded-Host` instead of `Host`. Default `false`.
   */
  trustProxy: boolean
  /** Supported subprotocols, in order of preference (`Sec-WebSocket-Protocol`). */
  protocols?: readonly string[]
  /** Maximum message size in bytes (closes with 1009). Default 1 MiB. */
  maxPayload: number
  /** Ping/pong interval in ms (Node/Express/Fastify); `0` turns it off. Default 30000. */
  heartbeatInterval: number
  /** Bun: seconds without traffic before closing (with `sendPings`). Default 120. */
  idleTimeout: number
  /** Pending bytes on the socket from which `send()` applies `backpressure`. Default 1 MiB. */
  maxBufferedAmount: number
  /**
   * Received messages waiting for the handler (serial queue). Above that the
   * connection closes with 1008 (`Too many pending messages`). Default 1024.
   */
  maxQueuedMessages: number
  /**
   * Bytes of the received messages waiting for the handler, the running one included.
   * A message that would go over it closes the connection with 1008. One that finds
   * nothing waiting always passes: `maxPayload` limits it. Default 4 MiB.
   */
  maxQueuedBytes: number
  /** `drop` drops the message; `close` closes the connection with 1008. */
  backpressure: 'drop' | 'close'
  /** Time (ms) `app.close()` waits for the closing handshake before dropping the sockets. */
  closeTimeout: number
  /** `permessage-deflate` compression. Default `false`. */
  perMessageDeflate: boolean
  /**
   * Message invalid for the schema: `close` (1007, fixed reason `Invalid message`, or `Invalid JSON` for text that does not parse)
   * or `error` (sends `{ error, message, issues? }` and keeps it open; each issue is
   * `{ path, message, code }` and never carries the received value).
   */
  invalidMessage: 'close' | 'error'
}

/**
 * Parameters of a path (`/chat/:room` -> `{ room: string }`). url-parser types
 * (`:id.number`, `:on.boolean`, `:tags.array`) become the
 * matching type, as the core does in `url.getParams()`.
 */
export type WebSocketParams<Path extends string> =
  string extends Path
    ? Record<string, string>
    : Path extends `${string}:${infer Rest}`
      ? Rest extends `${infer Name}/${infer Tail}`
        ? { [K in ParamName<Name>]: ParamType<Name> } & WebSocketParams<`/${Tail}`>
        : { [K in ParamName<Rest>]: ParamType<Rest> }
      : {}

/** Parameter name of a segment (without `.type` or `=default`). */
type ParamName<Segment extends string> =
  Segment extends `${infer Name}=${string}` ? ParamName<Name>
    : Segment extends `${infer Name}.${string}` ? Name
      : Segment

/** TS type of the parameter according to the url-parser suffix (`.number`, `.boolean`, `.array`). */
type ParamType<Segment extends string> =
  Segment extends `${string}.${infer Type}`
    ? Type extends `number${string}` ? number
      : Type extends `boolean${string}` ? boolean
        : Type extends `array${string}` ? string[]
          : string
    : string

/** Data received by `message`: typed by the schema, or raw (`string` for text, `Uint8Array` for binary). */
export type WebSocketMessageData<S> = [S] extends [AnySchema] ? InferSchema<S> : string | Uint8Array

/** Data attached by the `upgrade` hook (returned object) in `conn.data`. */
export type WebSocketUpgradeResult<Data> = boolean | Data

/** Options of `.ws({...})` on a route. */
export interface WebSocketRouteOptions<
  S extends AnySchema | undefined = AnySchema | undefined,
  Params extends Record<string, unknown> = Record<string, string>,
  Data extends object = Record<string, unknown>,
  Context = Record<string, unknown>
> {
  /** Schema (kfg or zod) of the messages: text is parsed as JSON and validated; a failure closes with 1007. */
  schema?: S
  /** Overrides the plugin `origins` on this route. */
  origins?: WebSocketOriginPolicy
  /**
   * Message limit of this route (bytes); never above the plugin limit.
   * Node/Express/Fastify refuse the frame already on read; on Bun the native
   * limit is the plugin one and the route one is checked after the frame is received.
   */
  maxPayload?: number
  /**
   * Decides the handshake, after the `onRequest` hooks of the plugins and the route
   * middlewares. `true` accepts, an object accepts and becomes `conn.data`; anything else
   * (`false`, `undefined`...) refuses with 401 (`WWW-Authenticate: Bearer`). Throwing a
   * `WebSocketError` answers with its status.
   *
   * @param request - Upgrade request.
   * @param context - What the route middlewares passed to `next()`, typed like in a handler.
   */
  upgrade?(request: WebSocketRequest, context: Context): WebSocketUpgradeResult<Data> | Promise<WebSocketUpgradeResult<Data>>
  /** Open connection (after the upgrade). */
  open?(conn: WebSocketConnection<Params, Data>): void | Promise<void>
  /** Received message (validated by the `schema`, if any). */
  message?(conn: WebSocketConnection<Params, Data>, data: WebSocketMessageData<S>): void | Promise<void>
  /** Connection closed with a code and a reason. A rejected `Promise` is logged. */
  close?(conn: WebSocketConnection<Params, Data>, code: number, reason: string): void | Promise<void>
  /** Error in a handler, or a protocol error of the client on Node. A rejected `Promise` is logged. */
  error?(conn: WebSocketConnection<Params, Data>, error: Error): void | Promise<void>
  /** The output buffer drained after a `send()` that returned `queued`. A rejected `Promise` is logged. */
  drain?(conn: WebSocketConnection<Params, Data>): void | Promise<void>
}

/** Erased shape of the options, as they sit in `RouteInspector.inspect(route).extensions.ws`. */
export type AnyWebSocketRouteOptions = WebSocketRouteOptions<AnySchema | undefined, Record<string, unknown>, object>
