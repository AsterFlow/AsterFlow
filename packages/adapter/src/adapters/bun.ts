import { createBunRequest, Request } from '@asterflow/request'
import type { ResponseStreamError } from '@asterflow/response'
import type { Server } from 'bun'
import { Adapter, DEFAULT_GRACE_MS } from '../controllers/Adapter'
import { Runtime } from '../types/adapter'
import type { Sender, ServeOptions } from '../types/bun'
import { AdapterErrors } from '../utils/AdapterErrors'

/** How long `close()` waits for `stop(true)` after the grace period. */
const BUN_FORCE_SETTLE_MS = 1000
/** Default `maxRequestBodySize` of `Bun.serve`. */
const BUN_MAX_BODY_BYTES = 128 * 1024 * 1024
/** Distinct HTTP methods whose `send` callback is cached per `listen()`. */
const MAX_CACHED_METHODS = 32

export default new Adapter({
  runtime: Runtime.Bun,
  async listen(params, callback) {
    try {
      const conflict = this.alreadyListening()
      if (conflict) throw conflict
      if (typeof Bun === 'undefined') throw new Error('adapters.bun needs the Bun runtime: run the app with `bun`, or use adapters.node')
      const registered = this.upgrades.bunWebSocket
      if (registered && 'websocket' in params && params.websocket) {
        throw new Error('A websocket handler was passed to listen() and another was registered with upgrades.setBunWebSocket(); use only one')
      }

      // `own`: the `websocket` passed to `listen()` (fixed for this cycle); `active`: the one the server uses now.
      // They come before `fetch`: the upgrade checks the handler Bun actually has (`active`),
      // not the registry one (a `clearBunWebSocket()` while the server is up does not remove Bun's handler).
      const own = 'websocket' in params ? params.websocket : undefined
      let active = registered ?? own
      // Resolved once per `listen()` (mixins are already upgraded by then): the
      // effective `Request` class and one `send` callback per HTTP method, so a
      // request allocates neither a closure nor the `toResponse()` options.
      const RequestClass = this.classes.get(Request)
      const onStreamError = (err: ResponseStreamError): void => this.reportStreamError(err)
      const senders = new Map<string, Sender>()
      const senderFor = (method: string): Sender => {
        let sender = senders.get(method)
        if (sender === undefined) {
          const options = { method, onStreamError, silentStreamAbort: true }
          sender = (response, request) => response.toResponse(options, request)
          // Bounded: arbitrary method tokens from clients are not cached past a small set.
          if (senders.size < MAX_CACHED_METHODS) senders.set(method, sender)
        }
        return sender
      }
      const fetch = async (raw: globalThis.Request, server: Server<unknown>): Promise<Response | undefined> => {
        const request = createBunRequest(raw, RequestClass, server)
        // Upgrade accepted: Bun already answered 101 and `fetch` must return `undefined`.
        // The handler must return the result of `server.upgrade()`; without `websocket` in
        // `Bun.serve` the upgrade never happens, so the request goes on to routing.
        if (this.upgrades.size > 0 && raw.headers.has('upgrade') && await this.upgrade({ runtime: Runtime.Bun, request, raw, server })) {
          if (active) return undefined
          const message = 'An upgrade handler returned true but no Bun websocket handler is registered (upgrades.setBunWebSocket()); the request was routed normally'
          if (this.logger) this.logger.error(message)
          else console.error(message)
        }
        return await this.dispatch(request, senderFor(raw.method)) ?? AdapterErrors.bare()
      }
      // Above it Bun answers an empty 413 by itself, before the limit of the app applies.
      const ceiling = Math.min(Math.max(this.limits.maxBodyBytes ?? 0, BUN_MAX_BODY_BYTES), Number.MAX_SAFE_INTEGER)
      const options = { ...params, maxRequestBodySize: params.maxRequestBodySize ?? ceiling, ...(active ? { websocket: active } : {}), fetch } as ServeOptions
      const server = Bun.serve(options)

      // Socket handlers registered after `listen()` come in through `server.reload()`,
      // unless `listen()` already received its own `websocket` (conflict).
      let warnedRemoval = false
      const off = this.upgrades.onChange(() => {
        const current = this.upgrades.bunWebSocket
        // Removed while the server is up: Bun does not accept dropping `websocket` on reload; it applies on the next `listen()`.
        if (!current) {
          if (active && !warnedRemoval) {
            warnedRemoval = true
            const message = 'The Bun websocket handler was removed while the server is running; Bun keeps the current handler and upgrades still succeed until the next listen()'
            if (this.logger) this.logger.warn(message)
            else console.warn(message)
          }
          return
        }
        if (current === active) return
        if (own) {
          const message = 'A websocket handler was registered after listen() but listen() already received one; the new handler was ignored; call upgrades.clearBunWebSocket() before the next listen() or it will throw a conflict'
          if (this.logger) this.logger.error(message)
          else console.error(message)
          return
        }
        // The reload applies to new connections; sockets already open keep the previous handler.
        try {
          server.reload({ ...options, websocket: current } as ServeOptions)
          active = current
          // New active handler: a future removal warns again.
          warnedRemoval = false
        } catch (err) {
          const message = 'Failed to install the new Bun websocket handler with server.reload(); the previous handler stays active'
          if (this.logger) this.logger.error(message, err)
          else console.error(message, err)
        }
      })
      this.handle = {
        server,
        async stop({ force, graceMs = DEFAULT_GRACE_MS }) {
          off()
          if (force || graceMs === Infinity) return server.stop(force)
          const timers: Array<ReturnType<typeof setTimeout>> = []
          const after = (ms: number) => new Promise<'timeout'>((resolve) => { timers.push(setTimeout(() => resolve('timeout'), ms)) })
          // `allSettled`: never rejects, no dangling error callback.
          const graceful = Promise.allSettled([server.stop(false)])
          try {
            // The pending `stop(false)` may never resolve (body cancelled by BodyLimit, stuck handler).
            const outcome = await Promise.race([graceful, after(graceMs)])
            if (outcome !== 'timeout') {
              // A failed graceful stop goes to the caller (`close()` can be retried).
              if (outcome[0].status === 'rejected') throw outcome[0].reason
              return
            }
            // `stop(true)` closes the sockets at once, but the promise still waits for pending handlers:
            // close() does not hang on it beyond a short limit.
            await Promise.race([Promise.allSettled([server.stop(true)]), after(BUN_FORCE_SETTLE_MS)])
          } finally {
            for (const timer of timers) clearTimeout(timer)
          }
        }
      }
    } catch (err) {
      const error = AdapterErrors.toError(err)
      callback?.(error)
      throw error
    }
    callback?.(null)
  }
})
