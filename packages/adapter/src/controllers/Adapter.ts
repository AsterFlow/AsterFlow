import type { AsterRequest, Request, RequestLimits } from '@asterflow/request'
import { AsterResponse, ResponseStream, ResponseStreamError } from '@asterflow/response'
import {
  Runtime,
  type AdapterSettings,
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
import { UpgradeRegistry } from './UpgradeRegistry'

/** Default `CloseOptions.graceMs` of every adapter. */
export const DEFAULT_GRACE_MS = 3000

/**
 * Serves one runtime. The `adapters.*` singletons are shared: each app works on its own
 * `clone()`. No `#private` fields: their brand check would fail on a clone.
 */
export class Adapter<Type extends Runtime> {
  readonly runtime: Type
  readonly listen: OptionsDriver<Type>['listen']
  /** Without one (standalone use), errors go to the `console`. */
  logger: AdapterLogger | undefined = undefined
  /**
   * Resolves the effective class (with the app's mixins) of `Request`/`AsterResponse`.
   * The default returns the class itself.
   */
  classes: ClassResolver = { get: (base) => base }
  onRequest: ((request: Request<Type>, response: AsterResponse) => Promise<AsterResponse> | AsterResponse) | undefined = undefined
  /**
   * Last step before sending, for every response (errors included). It may replace
   * the response; if it throws, a 500 is sent.
   */
  onSend: ((request: Request<Type>, response: AsterResponse) => Promise<AsterResponse> | AsterResponse) | undefined = undefined
  /**
   * Runs once per request after sending, with the response that was sent (including
   * the fallback 500) and the send error, if any. Its own errors are only logged.
   */
  onFinal: ((request: Request<Type>, response: AsterResponse, error?: unknown) => Promise<void> | void) | undefined = undefined
  /** Given to every request as `request.limits` (shared: replace it, never change it). */
  limits: RequestLimits = Object.freeze({})
  /** Running server (set by `listen()`, cleared by `close()`). */
  handle: ServerHandle<Type> | undefined = undefined
  /** `close()` in progress; concurrent calls await the same `Promise`. */
  closing: Promise<void> | undefined = undefined
  /** Upgrade (WebSocket) handlers; each clone has its own. */
  upgrades: UpgradeRegistry<Type> = new UpgradeRegistry<Type>()

  constructor ({ runtime, listen }: OptionsDriver<Type> & ThisType<Adapter<Type>>) {
    this.runtime = runtime
    this.listen = listen
  }

  /**
   * Copy for one app, with its own server state: closing it does not stop another app that
   * uses the same adapter. Everything else is inherited from this adapter.
   *
   * @param settings - What the app sets on its copy.
   * @returns The copy.
   */
  clone(settings: AdapterSettings<Type>): this {
    const copy: this = Object.create(this)
    return Object.assign(copy, settings, { upgrades: new UpgradeRegistry<Type>(), handle: undefined, closing: undefined })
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
    this.limit(context.request)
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
   * Single path for every runtime: runs `onRequest`, then `onSend`, and hands the
   * response to the adapter's native `send`. Without `onRequest`, or when the handler or
   * serialization throws, `send` receives the standardized 500 (which also goes through
   * `onSend`; if `onSend` throws there, the 500 is sent as is). A thrown `AsterResponse`
   * is the response.
   * `onFinal` runs afterwards with the response that was sent.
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
    this.limit(request)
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
      const final = this.onSend ? this.onSend(request, response) : response
      sent = this.forHead(request, isThenable(final) ? await final : final)
      if (sent.body !== body) {
        // A new stream may read from the previous one (compression): only a plain body makes it useless.
        if (!ResponseStream.isStream(sent.body)) this.release(body)
        body = sent.body
      }
      const pending = send(sent, request)
      return isThenable(pending) ? await pending : pending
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
      if (this.onFinal && sent) {
        const finished = this.finalHook(request, sent, failure)
        if (finished) await finished
      }
    }
  }

  /**
   * Gives `limits` to a request. What the request already sets for itself wins. A declined
   * upgrade arrives here twice, so a request that already shares `limits` is left alone.
   *
   * @param request - Request that arrived.
   */
  protected limit(request: Pick<AsterRequest, 'limits'>): void {
    if (request.limits === this.limits) return
    request.limits = request.limits ? { ...this.limits, ...request.limits } : this.limits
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
   * Guarded `onFinal`: a failure (sync throw or rejection) is logged and never reaches
   * the transport. Not `async`: when `onFinal` returns nothing, no `Promise` is created.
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

  /** `onSend` on the error path: if it also throws, the error response is sent without it. */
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
