import { createBunRequest, Request } from '@asterflow/request'
import type { Server } from 'bun'
import { Adapter } from '../controllers/Adapter'
import { Runtime } from '../types/adapter'
import { AdapterErrors } from '../utils/errorHandler'

/** Padrão de `CloseOptions.graceMs` no Bun (ver o README do adapter). */
const BUN_DEFAULT_GRACE_MS = 3000
/** Quanto o `close()` espera o `stop(true)` depois do prazo gracioso. */
const BUN_FORCE_SETTLE_MS = 1000

type ServeOptions = Parameters<typeof Bun.serve<unknown>>[0]

export default new Adapter({
  runtime: Runtime.Bun,
  listen(params, callback) {
    try {
      const conflict = this.alreadyListening()
      if (conflict) throw conflict
      const registered = this.upgrades.bunWebSocket
      if (registered && 'websocket' in params && params.websocket) {
        throw new Error('A websocket handler was passed to listen() and another was registered with upgrades.setBunWebSocket(); use only one')
      }

      // `own`: o `websocket` passado ao `listen()` (fixo neste ciclo); `active`: o que o servidor usa agora.
      // Ficam antes do `fetch`: o upgrade confere o handler que o Bun de fato tem (`active`),
      // não o do registro (um `clearBunWebSocket()` com o servidor no ar não tira o handler do Bun).
      const own = 'websocket' in params ? params.websocket : undefined
      let active = registered ?? own
      const fetch = async (raw: globalThis.Request, server: Server<unknown>): Promise<Response | undefined> => {
        const request = createBunRequest(raw, this.classes.get(Request), server)
        // Upgrade aceito: o Bun já respondeu 101 e o `fetch` precisa devolver `undefined`.
        // O handler deve devolver o resultado de `server.upgrade()`; sem `websocket` no
        // `Bun.serve` o upgrade nunca acontece, então o pedido segue para o roteamento.
        if (this.upgrades.size > 0 && raw.headers.has('upgrade') && await this.upgrade({ runtime: Runtime.Bun, request, raw, server })) {
          if (active) return undefined
          const message = 'An upgrade handler returned true but no Bun websocket handler is registered (upgrades.setBunWebSocket()); the request was routed normally'
          if (this.logger) this.logger.error(message)
          else console.error(message)
        }
        return await this.dispatch(request, (response) => response.toResponse({ method: raw.method, onStreamError: (err) => this.reportStreamError(err), silentStreamAbort: true })) ?? AdapterErrors.bare()
      }
      const options = { ...params, ...(active ? { websocket: active } : {}), fetch } as ServeOptions
      const server = Bun.serve(options)

      // Handlers de socket registrados depois do `listen()` entram via `server.reload()`,
      // a não ser que o `listen()` já tenha recebido um `websocket` próprio (conflito).
      let warnedRemoval = false
      const off = this.upgrades.onChange(() => {
        const current = this.upgrades.bunWebSocket
        // Removido com o servidor no ar: o Bun não aceita tirar o `websocket` num reload; vale no próximo `listen()`.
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
        // O reload vale para conexões novas; sockets já abertos seguem com o handler anterior.
        try {
          server.reload({ ...options, websocket: current } as ServeOptions)
          active = current
          // Novo handler ativo: uma remoção futura volta a avisar.
          warnedRemoval = false
        } catch (err) {
          const message = 'Failed to install the new Bun websocket handler with server.reload(); the previous handler stays active'
          if (this.logger) this.logger.error(message, err)
          else console.error(message, err)
        }
      })
      this.handle = {
        server,
        async stop({ force, graceMs = BUN_DEFAULT_GRACE_MS }) {
          off()
          if (force || graceMs === Infinity) return server.stop(force)
          const timers: Array<ReturnType<typeof setTimeout>> = []
          const after = (ms: number) => new Promise<'timeout'>((resolve) => { timers.push(setTimeout(() => resolve('timeout'), ms)) })
          // `allSettled`: nunca rejeita, sem callback de erro solto.
          const graceful = Promise.allSettled([server.stop(false)])
          try {
            // O `stop(false)` pendente pode nunca resolver (corpo cancelado pelo BodyLimit, handler preso).
            const outcome = await Promise.race([graceful, after(graceMs)])
            if (outcome !== 'timeout') {
              // Falha do stop gracioso segue para quem chamou (o `close()` pode ser repetido).
              if (outcome[0].status === 'rejected') throw outcome[0].reason
              return
            }
            // `stop(true)` fecha os sockets na hora, mas a promise ainda espera handlers pendentes:
            // o close() não fica preso nela além de um limite curto.
            await Promise.race([Promise.allSettled([server.stop(true)]), after(BUN_FORCE_SETTLE_MS)])
          } finally {
            for (const timer of timers) clearTimeout(timer)
          }
        }
      }

      callback?.(null)
    } catch (err) {
      callback?.(AdapterErrors.toError(err))
    }
  }
})
