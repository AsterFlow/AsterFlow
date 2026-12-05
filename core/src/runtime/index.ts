import { Runtime, type AsterRequest, type Request, type RequestLimits } from '@asterflow/request'
import { AsterResponse, HttpErrorBody, isAsterResponse, ResponseStream, ResponseStreamError } from '@asterflow/response'
import type {
  RuntimeLogger,
  ClassResolver,
  CloseOptions,
  ListenOptions,
  ServerHandle,
  ServerMap,
  UpgradeContext,
  UpgradeHandler
} from '../types/runtime'
import { serve as serveBun } from './bun'
import { serve as serveNode } from './node'
import { UpgradeRegistry } from './upgrades'

/** Default `CloseOptions.graceMs`. */
export const DEFAULT_GRACE_MS = 3000

/** Runtime the process runs on: Bun when its global exists, Node.js otherwise. */
export const runtime: Runtime = typeof Bun === 'undefined' ? Runtime.Node : Runtime.Bun

/** Hook of the app that answers (`onRequest`) or sees (`onSend`) every response. */
type Hook = (request: Request<Runtime>, response: AsterResponse) => Promise<AsterResponse> | AsterResponse

/** What the app gives its adapter. */
export interface RuntimeOptions {
  logger: RuntimeLogger
  /** Resolves the effective class (with the app's mixins) of `Request`/`AsterResponse`. */
  classes: ClassResolver
  /** Given to every request as `request.limits` (shared: replace it, never change it). */
  limits: RequestLimits
  /** Answers a request. */
  onRequest: Hook
  /** Last step before sending, for every response (errors included). It may replace the response; if it throws, a 500 is sent. */
  onSend: Hook
  /** Runs once per request after sending, with the response that was sent and the send error, if any. Its own errors are only logged. */
  onFinal: (request: Request<Runtime>, response: AsterResponse, error?: unknown) => Promise<void> | void
}

/**
 * Serves one app on the runtime the process runs on (`runtime`). Created by the
 * app; the code of each runtime lives in `./bun` and `./node`.
 *
 * @internal Used by first-party plugins (WebSocket upgrades) through `app.adapter`.
 */
export class Adapter {
  /** Runtime that serves the app. */
  readonly runtime: Runtime = runtime
  /** Running server (set by `listen()`, cleared by `close()`). */
  handle: ServerHandle | undefined = undefined
  /** `close()` in progress; concurrent calls await the same `Promise`. */
  closing: Promise<void> | undefined = undefined
  /** Upgrade (WebSocket) handlers. */
  readonly upgrades = new UpgradeRegistry()
  logger: RuntimeLogger
  /** Resolves the effective class (with the app's mixins) of `Request`/`AsterResponse`. */
  readonly classes: ClassResolver
  /** Given to every request as `request.limits` (shared: replace it, never change it). */
  limits: RequestLimits
  /** Answers a request. */
  onRequest: Hook
  /** Last step before sending, for every response (errors included). It may replace the response; if it throws, a 500 is sent. */
  onSend: Hook
  /** Runs once per request after sending, with the response that was sent and the send error, if any. Its own errors are only logged. */
  onFinal: RuntimeOptions['onFinal']

  constructor ({ logger, classes, limits, onRequest, onSend, onFinal }: RuntimeOptions) {
    this.logger = logger
    this.classes = classes
    this.limits = limits
    this.onRequest = onRequest
    this.onSend = onSend
    this.onFinal = onFinal
  }

  /** Native server (`Bun.Server` or `http.Server`) after `listen()`; `undefined` before it and after `close()`. */
  get server(): ServerMap[Runtime] | undefined {
    return this.handle?.server
  }

  /**
   * Starts the native server of `runtime`.
   *
   * @param options - Port and interface.
   */
  async listen({ port = 3000, hostname }: ListenOptions = {}): Promise<void> {
    this.handle = await (this.runtime === Runtime.Bun ? serveBun : serveNode)(this, { port, hostname })
  }

  /**
   * Registers an upgrade (WebSocket) handler. May be called before or
   * after `listen()`; returns the function that removes it. On Bun it only
   * runs when `upgrades.set()` gave the socket handlers before `listen()`.
   */
  onUpgrade(handler: UpgradeHandler): () => void {
    return this.upgrades.add(handler)
  }

  /** Called by the runtimes on every upgrade request; `true` when a handler took it over. */
  async upgrade(context: UpgradeContext): Promise<boolean> {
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

  /**
   * Single path for every runtime: runs `onRequest`, then `onSend`, and hands the
   * response to the runtime's native `send`. When the handler or serialization
   * throws, `send` receives the standardized 500 (which also goes through `onSend`;
   * if `onSend` throws there, the 500 is sent as is). A thrown `AsterResponse` is
   * the response. `onFinal` runs afterwards with the response that was sent.
   * Never rejects: if even the 500 fails (e.g. headers already sent) it resolves
   * `undefined`. A failure in a streaming body (`ResponseStreamError`) is only logged.
   *
   * @typeParam T - Result of the native `send`.
   * @param request - Incoming request.
   * @param send - Writes the final response to the runtime; it also receives `request`.
   * @param refusal - Response already decided (e.g. a WebSocket handshake was refused):
   * `onRequest` is skipped, `onSend` and `onFinal` still run.
   * @returns What `send` returned, or `undefined` when nothing could be sent.
   */
  async dispatch<T>(request: Request<Runtime>, send: (response: AsterResponse, request: Request<Runtime>) => T | Promise<T>, refusal?: AsterResponse): Promise<T | undefined> {
    // Response handed to `send` (the last attempt) and the send failure, for `onFinal`.
    let sent: AsterResponse | undefined
    let failure: unknown
    // Body waiting to be sent: a stream (open file...) that ends up not being sent is released.
    let body: unknown
    // Resolved once per request (not per use): the effective class with the app mixins.
    const ResponseClass = this.classes.get(AsterResponse)
    try {
      this.limit(request)
      const produced = refusal ?? this.onRequest(request, new ResponseClass())
      const response = isThenable(produced) ? await produced : produced
      body = response.body
      const final = this.onSend(request, response)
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
        const fallback = isAsterResponse(err) ? err : this.internal(err, ResponseClass)
        sent = this.forHead(request, await this.sendHook(request, fallback))
        return await send(sent, request)
      } catch (fatal) {
        failure = fatal
        this.logger.error('Failed to send the error response', fatal)
        return undefined
      }
    } finally {
      if (sent) {
        const finished = this.finalHook(request, sent, failure)
        if (finished) await finished
      }
    }
  }

  /**
   * Logs a streaming body failure (headers already sent): client abort at
   * `debug`, source failure at `error`. Bun passes it as the `onStreamError`
   * of `toResponse()`.
   */
  reportStreamError(err: ResponseStreamError): void {
    if (err.aborted) this.logger.debug('Client closed the connection while streaming the response')
    else this.logger.error('Failed to stream the response body', err.cause)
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
   * The standardized 500 (`HttpErrorBody.internal`: fixed message, reason only outside production).
   *
   * @param err - What was thrown.
   * @param Response - The app's effective `AsterResponse` class.
   */
  protected internal(err: unknown, Response: typeof AsterResponse): AsterResponse {
    this.logger.error('Unhandled exception in adapter', err)
    return new Response().status(500).json(HttpErrorBody.internal(err))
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
   * `asHead()` and is sent without a body on every runtime, keeping headers and `Content-Length`.
   */
  protected forHead(request: Request<Runtime>, response: AsterResponse): AsterResponse {
    if (request.getMethod().toUpperCase() === 'HEAD') response.asHead()
    return response
  }

  /**
   * Guarded `onFinal`: a failure (sync throw or rejection) is logged and never reaches
   * the runtime. Not `async`: when `onFinal` returns nothing, no `Promise` is created.
   *
   * @returns A `Promise` that never rejects when `onFinal` is pending, else `undefined`.
   */
  protected finalHook(request: Request<Runtime>, response: AsterResponse, error: unknown): Promise<void> | undefined {
    let pending: Promise<void> | void
    try {
      pending = this.onFinal(request, response, error)
    } catch (err) {
      this.logger.error('onFinal failed', err)
      return undefined
    }
    return isThenable(pending) ? Promise.resolve(pending).then(undefined, (err: unknown) => this.logger.error('onFinal failed', err)) : undefined
  }

  /** `onSend` on the error path: if it also throws, the error response is sent without it. */
  protected async sendHook(request: Request<Runtime>, response: AsterResponse): Promise<AsterResponse> {
    try {
      return await this.onSend(request, response)
    } catch (err) {
      this.logger.error('onSend failed while sending an error response', err)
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
