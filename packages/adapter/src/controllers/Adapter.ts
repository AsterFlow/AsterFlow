import type { Request } from '@asterflow/request'
import { AsterResponse, ResponseStream, ResponseStreamError } from '@asterflow/response'
import {
  Runtime,
  type ClassResolver,
  type CloseOptions,
  type OptionsDriver,
  type ServerHandle,
  type ServerMap,
  type UpgradeContext,
  type UpgradeHandler
} from '../types/adapter'
import type { AdapterLogger } from '../types/logger'
import { AdapterErrors } from '../utils/errorHandler'
import { TRACE_ENABLED, traceSpan } from '../utils/trace'
import { UpgradeRegistry } from './UpgradeRegistry'

/** Default `CloseOptions.graceMs` of every adapter. */
export const DEFAULT_GRACE_MS = 3000

/**
 * No `#private` fields: the core clones the singleton with `Object.create` per app
 * and the brand check of a private field would fail on the clone. Per-app state
 * lives in public fields (the core redefines them as own properties of the driver)
 * and behavior lives on the prototype, where mixins can reach it.
 */
export class Adapter<Type extends Runtime> {
  readonly runtime: Type
  readonly listen: OptionsDriver<Type>['listen']
  /** Set by the core (`app.logger.child('adapter')`); without it (standalone use) errors go to the `console`. */
  logger: AdapterLogger | undefined = undefined
  /**
   * Resolves the effective class (with the app's mixins) of `Request`/`AsterResponse`.
   * The core replaces it with `app.classes`; the default returns the class itself.
   */
  classes: ClassResolver = { get: (base) => base }
  onRequest: ((request: Request<Type>, response: AsterResponse) => Promise<AsterResponse> | AsterResponse) | undefined = undefined
  /**
   * Last step before sending, for EVERY response (route, 404, short-circuit,
   * 422, exceptions and adapter errors). The core wires it to the plugins' `onSend`
   * hooks through the `HookRunner` pipeline strategy (`@asterflow/plugin`): each hook
   * may replace the response, final hooks run last and a throwing hook yields a 500.
   */
  onSend: ((request: Request<Type>, response: AsterResponse) => Promise<AsterResponse> | AsterResponse) | undefined = undefined
  /**
   * After sending, once per request, with the response that was actually sent
   * (including the fallback 500) and the send error, if any. Its errors are
   * logged and swallowed. The core wires it to the plugins' `onFinal` hooks through
   * the `HookRunner` settled strategy (`@asterflow/plugin`): every hook runs, failures are logged.
   */
  onFinal: ((request: Request<Type>, response: AsterResponse, error?: unknown) => Promise<void> | void) | undefined = undefined
  /**
   * Body limit in bytes, copied to `request.maxBodyBytes` (`AsterFlowOptions.maxBodyBytes`).
   * `undefined` is the 1 MiB default of `@asterflow/request`; `Infinity` turns the limit off.
   */
  maxBodyBytes: number | undefined = undefined
  /** Draining after a 413 (`AsterFlowOptions.body`), copied to `request.drainCap`/`request.drainTimeoutMs`. */
  drainCap: number | undefined = undefined
  drainTimeoutMs: number | undefined = undefined
  /** Longest a body may take to arrive (`AsterFlowOptions.body.timeoutMs`), copied to `request.bodyTimeoutMs`. */
  bodyTimeoutMs: number | undefined = undefined
  /** App default for `request.getOrigin()` (`AsterFlowOptions.trustProxy`), copied to `request.trustProxy`. */
  trustProxy: boolean | undefined = undefined
  /** Running server (set by `listen()`, cleared by `close()`). */
  handle: ServerHandle<Type> | undefined = undefined
  /** `close()` in progress; concurrent calls await the same `Promise`. */
  closing: Promise<void> | undefined = undefined
  /** Upgrade (WebSocket) handlers of this app; the core creates one per app. */
  upgrades: UpgradeRegistry<Type> = new UpgradeRegistry<Type>()

  constructor ({ runtime, listen }: OptionsDriver<Type> & ThisType<Adapter<Type>>) {
    this.runtime = runtime
    this.listen = listen
  }

  /** Native server (`http.Server` or `Bun.Server`) after `listen()`; `undefined` before it and after `close()`. */
  get server(): ServerMap[Type] | undefined {
    return this.handle?.server
  }

  /**
   * Registers an upgrade (WebSocket) handler. May be called before or
   * after `listen()`; returns the function that removes it.
   */
  onUpgrade(handler: UpgradeHandler<Type>): () => void {
    return this.upgrades.add(handler)
  }

  /** Called by the adapters on every upgrade request; `true` when a handler took it over. */
  async upgrade(context: UpgradeContext<Type>): Promise<boolean> {
    return this.upgrades.run(context)
  }

  /**
   * Stops the server and resolves once it has closed. Without `listen()` (or when
   * already closed) it does nothing. `force` also closes active connections.
   * The `handle` is only cleared after `stop()` resolves: if it fails,
   * `close()` rejects and can be retried.
   */
  close(options: CloseOptions = {}): Promise<void> {
    const handle = this.handle
    if (!handle) return Promise.resolve()
    this.closing ??= (async () => {
      try {
        await handle.stop(options)
        if (this.handle === handle) this.handle = undefined
      } finally {
        this.closing = undefined
      }
    })()
    return this.closing
  }

  /** Error for a second `listen()` without `close()` (the first server would become unreachable). */
  protected alreadyListening(): Error | undefined {
    return this.handle ? new Error('The adapter is already listening; call close() before calling listen() again') : undefined
  }

  /**
   * Single path for every runtime: runs `onRequest`, then `onSend` (the
   * `HookRunner` pipeline strategy), and hands the response to the adapter's native
   * `send`. Without `onRequest`, or when the handler or serialization throws, `send`
   * receives the standardized 500 (which also goes through `onSend`; if `onSend`
   * throws there, the 500 is sent as is). A thrown `AsterResponse` is the response.
   * `onFinal` (the `HookRunner` settled strategy) runs afterwards with the response
   * that was sent.
   * Never rejects: if even the 500 fails (e.g. headers already sent) it resolves
   * `undefined`. A failure in a streaming body (`ResponseStreamError`) is only logged.
   *
   * @typeParam T - Result of the native `send`.
   * @param request - Incoming request.
   * @param send - Writes the final response to the runtime; it also receives `request`.
   * @param refusal - Response already decided (e.g. the host framework refused the
   * request): `onRequest` is skipped, `onSend` and `onFinal` still run.
   * @returns What `send` returned, or `undefined` when nothing could be sent.
   */
  async dispatch<T>(request: Request<Type>, send: (response: AsterResponse, request: Request<Type>) => T | Promise<T>, refusal?: AsterResponse): Promise<T | undefined> {
    if (this.maxBodyBytes !== undefined && request.maxBodyBytes === undefined) request.maxBodyBytes = this.maxBodyBytes
    if (this.drainCap !== undefined && request.drainCap === undefined) request.drainCap = this.drainCap
    if (this.drainTimeoutMs !== undefined && request.drainTimeoutMs === undefined) request.drainTimeoutMs = this.drainTimeoutMs
    if (this.trustProxy !== undefined && request.trustProxy === undefined) request.trustProxy = this.trustProxy
    if (this.bodyTimeoutMs !== undefined && request.bodyTimeoutMs === undefined) request.bodyTimeoutMs = this.bodyTimeoutMs
    // Response handed to `send` (the last attempt) and the send failure, for `onFinal`.
    let sent: AsterResponse | undefined
    let failure: unknown
    // Body waiting to be sent: a stream (open file...) that ends up not being sent is released.
    let body: unknown
    // Resolved once per request (not per use): the effective class with the app mixins.
    const ResponseClass = this.classes.get(AsterResponse)
    try {
      const produced = refusal ?? (this.onRequest ? this.onRequest(request, new ResponseClass()) : AdapterErrors.missingHandler(ResponseClass))
      const response = isThenable(produced) ? await produced : produced
      body = response.body
      const sendStart = TRACE_ENABLED ? performance.now() : 0
      const final = this.onSend ? this.onSend(request, response) : response
      sent = this.forHead(request, isThenable(final) ? await final : final)
      if (sent.body !== body) {
        // A new stream may read from the previous one (compression): only a plain body makes it useless.
        if (!ResponseStream.isStream(sent.body)) this.release(body)
        body = sent.body
      }
      if (TRACE_ENABLED) traceSpan('onSend', sendStart)
      const writeStart = TRACE_ENABLED ? performance.now() : 0
      const pending = send(sent, request)
      const written = isThenable(pending) ? await pending : pending
      if (TRACE_ENABLED) traceSpan('write', writeStart)
      return written
    } catch (err) {
      if (err instanceof ResponseStreamError) {
        failure = err
        this.reportStreamError(err)
        return undefined
      }

      this.release(body)
      try {
        const fallback = AdapterErrors.toResponse(err, this.logger, ResponseClass)
        sent = this.forHead(request, await this.sendHook(request, fallback))
        return await send(sent, request)
      } catch (fatal) {
        failure = fatal
        if (this.logger) this.logger.error('Failed to send the error response', fatal)
        else console.error('Failed to send the error response:', fatal)
        return undefined
      }
    } finally {
      const finalStart = TRACE_ENABLED ? performance.now() : 0
      if (this.onFinal && sent) {
        const finished = this.finalHook(request, sent, failure)
        if (finished) await finished
      }
      if (TRACE_ENABLED) traceSpan('onFinal', finalStart)
    }
  }

  /**
   * Releases a stream body that will not be sent (idempotent).
   *
   * @param body - Response body.
   */
  protected release(body: unknown): void {
    if (ResponseStream.isStream(body)) void ResponseStream.discard(body)
  }

  /**
   * `HEAD` (RFC 9110 §9.3.2): after the `onSend` hooks, the response is marked with
   * `asHead()` and is sent without a body on every transport, keeping headers and
   * `Content-Length`. Responses without `asHead` (old copies of the package) pass through as is.
   */
  protected forHead(request: Request<Type>, response: AsterResponse): AsterResponse {
    if (request.getMethod().toUpperCase() === 'HEAD' && typeof response.asHead === 'function') response.asHead()
    return response
  }

  /**
   * Guarded `onFinal` (`HookRunner` settled strategy): a failure (sync throw or
   * rejection) is logged and never reaches the transport. Not `async`: when
   * `onFinal` returns nothing (no hooks), no `Promise` is created.
   *
   * @returns A `Promise` that never rejects when `onFinal` is pending, else `undefined`.
   */
  protected finalHook(request: Request<Type>, response: AsterResponse, error: unknown): Promise<void> | undefined {
    let pending: Promise<void> | void | undefined
    try {
      pending = this.onFinal?.(request, response, error)
    } catch (err) {
      this.reportFinalError(err)
      return undefined
    }
    return isThenable(pending) ? Promise.resolve(pending).then(undefined, (err: unknown) => this.reportFinalError(err)) : undefined
  }

  /**
   * Logs an `onFinal` failure.
   *
   * @param err - What `onFinal` threw or rejected with.
   */
  protected reportFinalError(err: unknown): void {
    if (this.logger) this.logger.error('onFinal failed', err)
    else console.error('onFinal failed:', err)
  }

  /**
   * Logs a streaming body failure (headers already sent): client abort at
   * `debug`, source failure at `error`. The Fetch adapters (Bun, Fastify) pass it
   * as the `onStreamError` of `toResponse()`.
   */
  reportStreamError(err: ResponseStreamError): void {
    if (err.aborted) this.logger?.debug('Client closed the connection while streaming the response')
    else if (this.logger) this.logger.error('Failed to stream the response body', err.cause)
    else console.error('Failed to stream the response body:', err.cause)
  }

  /** `onSend` (`HookRunner` pipeline strategy) on the error path: if it also throws, the error response is sent without it. */
  protected async sendHook(request: Request<Type>, response: AsterResponse): Promise<AsterResponse> {
    if (!this.onSend) return response
    try {
      return await this.onSend(request, response)
    } catch (err) {
      if (this.logger) this.logger.error('onSend failed while sending an error response', err)
      else console.error('onSend failed while sending an error response:', err)
      return response
    }
  }
}

/**
 * Tells a thenable (callable `then`, as `await` checks) from a plain value, so
 * `dispatch()` only awaits what is pending.
 *
 * @typeParam T - Settled value type.
 * @param value - Callback result.
 * @returns `true` when `value` must be awaited.
 */
function isThenable<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
  return typeof value === 'object' && value !== null && typeof (value as { then?: unknown }).then === 'function'
}
