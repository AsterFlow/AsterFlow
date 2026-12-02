import type { Adapter, AnyAdapter, Runtime } from '@asterflow/adapter'
import type { Logger } from '../controllers/Logger'
import type { AsterFlowInstance } from '../controllers/Asterflow'
import type { AnyReminist, DefaultReminist } from './reminist'

/** Single definition that types the app; each `.controller()`/`.use()` replaces only the field that changes. */
export interface AsterFlowDef {
  /** Adapter (driver) of the HTTP runtime. */
  drive: AnyAdapter
  /** Typed route tree (Reminist). */
  routes: AnyReminist
  /** Extensions accumulated by the plugins (`.use()`). */
  extension: object
}

/** Default definition of `new AsterFlow()`: Node adapter, no routes and no extensions. */
export interface DefaultAsterFlowDef extends AsterFlowDef {
  drive: Adapter<Runtime.Node>
  routes: DefaultReminist
  extension: {}
}

/** Any AsterFlow instance, with no constraint on its definition. */
export type AnyAsterflow = AsterFlowInstance<AsterFlowDef>

/**
 * Instance with the plugin extensions (`.extends()`) applied.
 *
 * @typeParam AF - AsterFlow instance.
 */
export type ExtendedAsterflow<AF extends AnyAsterflow> =
  AF extends AsterFlowInstance<infer Def> ? AF & Def['extension'] : AF

/**
 * Options of the `new AsterFlow(options)` constructor.
 *
 * @typeParam Drive - Runtime adapter.
 */
export type AsterFlowOptions<Drive extends AnyAdapter> = {
  /** Runtime adapter (default: Node adapter). */
  driver?: Drive
  /** Root logger; the adapter and the plugins receive children of it. Accepts `Logger` subclasses. */
  logger?: Logger
  /**
   * Request body limit in bytes (default: 1 MiB; `Infinity` turns it off). Enforced
   * while reading (chunked included) by `getBody()` and `getBodyStream()` on every
   * adapter; above it the route answers 413 (`PAYLOAD_TOO_LARGE`). A body that an
   * Express parser of yours (`express.json()`) already turned into an object is only
   * checked by its `Content-Length`: set the parser's own `limit` too.
   */
  maxBodyBytes?: number
  /**
   * Upload draining after a 413 (`getBody()` and `getBodyStream()`), per app.
   * `drainCap` is the number of bytes discarded before the connection is closed and
   * `drainTimeoutMs` the longest the discard may take; without them, see the
   * defaults in the `@asterflow/request` README.
   *
   * `timeoutMs`: longest a body may take to arrive in `getBody()` (default: 30 s);
   * after it the route answers 408 (`BODY_TIMEOUT`).
   */
  body?: { drainCap?: number, drainTimeoutMs?: number, timeoutMs?: number }
  /**
   * Default of `request.getOrigin()`: `true` trusts `Forwarded`/
   * `X-Forwarded-Proto`/`X-Forwarded-Host`. Only enable it behind a proxy that
   * rewrites those headers. `getOrigin({ trustProxy })` on the call wins.
   */
  trustProxy?: boolean
}
