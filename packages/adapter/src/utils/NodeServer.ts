import { createNodeRequest, Request } from '@asterflow/request'
import type { IncomingMessage, Server, ServerOptions, ServerResponse } from 'http'
import type { Duplex } from 'stream'
import { DEFAULT_GRACE_MS, type Adapter } from '../controllers/Adapter'
import type { CloseOptions, ServerHandle } from '../types/adapter'
import type { NodeRuntime } from '../types/nodeServer'

/** Raw response for an upgrade no handler took over (the socket did not go through Node's HTTP). */
const UPGRADE_REQUIRED = 'HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'

/** How often (ms) a closing server drops the keep-alive connections that became idle. */
const IDLE_SWEEP_MS = 50

/** Lifecycle of an `http.Server` shared by the Node, Express and Fastify adapters. */
export class NodeServer {
  /**
   * `http.createServer` options of the Node adapter. On Node with
   * `shouldUpgradeCallback` (24.9+), only a request a handler can take over
   * becomes an `'upgrade'` event: with handlers registered and a protocol other than
   * `h2c` (`curl --http2` sends it over plain HTTP). The rest goes through normal
   * routing, as on Bun. Versions without the option ignore it.
   */
  static serverOptions<Type extends NodeRuntime>(adapter: Adapter<Type>): ServerOptions {
    const options = {
      shouldUpgradeCallback: (request: IncomingMessage) => adapter.upgrades.size > 0 && !NodeServer.isH2c(request)
    }
    return options as ServerOptions
  }

  /** `true` for `Upgrade: h2c` (cleartext HTTP/2, which the framework does not treat as an upgrade). */
  static isH2c(request: IncomingMessage): boolean {
    return /^\s*h2c\s*$/i.test(String(request.headers.upgrade ?? ''))
  }

  /**
   * Tells the client not to reuse the connection of a response sent while the
   * server is closing: a keep-alive client would otherwise hold `close()` open.
   *
   * @param output - Native response, before its headers are sent.
   */
  static endConnection(output: ServerResponse): void {
    if (!output.headersSent) output.setHeader('Connection', 'close')
  }

  /**
   * `ServerHandle` of an `http.Server`. `stop` closes the server and detaches the
   * upgrade listener; requests that arrive meanwhile are answered with `Connection:
   * close` and connections are dropped as they become idle. With `force`, destroys every
   * accepted socket, including in-flight requests and upgraded sockets
   * (Bun's `node:http` `closeAllConnections()` does not drop in-flight
   * requests, so the sockets are tracked here).
   * `close`: the framework's own close (e.g. `fastify.close()`).
   */
  static handle<Type extends NodeRuntime>(
    adapter: Adapter<Type>,
    server: Server,
    close: () => Promise<void> = () => NodeServer.closeServer(server)
  ): ServerHandle<Type> {
    const detach = NodeServer.bindUpgrades(adapter, server)
    const sockets = new Set<Duplex>()
    const track = (socket: Duplex) => {
      sockets.add(socket)
      socket.once('close', () => sockets.delete(socket))
    }
    server.on('connection', track)

    return {
      server,
      async stop({ force, graceMs = DEFAULT_GRACE_MS }: CloseOptions) {
        detach()
        const refuseReuse = (_request: IncomingMessage, output: ServerResponse) => NodeServer.endConnection(output)
        server.prependListener('request', refuseReuse)
        const closing = close()
        const destroyAll = () => {
          server.closeAllConnections()
          for (const socket of sockets) socket.destroy()
        }
        let timer: ReturnType<typeof setTimeout> | undefined
        let sweep: ReturnType<typeof setInterval> | undefined
        if (force) destroyAll()
        else {
          server.closeIdleConnections()
          // Responses whose headers left before `stop()` keep the connection alive: it goes idle later.
          sweep = setInterval(() => server.closeIdleConnections(), IDLE_SWEEP_MS)
          // Finite `graceMs`: after the deadline, the remaining connections drop as with `force`.
          if (Number.isFinite(graceMs)) timer = setTimeout(destroyAll, Math.max(0, graceMs))
        }
        try {
          await closing
        } finally {
          clearTimeout(timer)
          clearInterval(sweep)
          server.off('connection', track)
          server.off('request', refuseReuse)
        }
      }
    }
  }

  /**
   * Wires the `'upgrade'` event to the app handlers. The listener is only attached
   * when a handler exists (without one Node keeps its default behavior),
   * even if the first one is registered after `listen()`. An upgrade
   * no handler takes over gets `426 Upgrade Required` (with
   * `Connection: close`) before the socket closes; a handler that throws has its
   * socket destroyed. Node hands the socket over without an `'error'` listener, so one
   * is attached at once: a client reset while a handler is pending must not become an
   * uncaught exception. Difference from Bun: there an unclaimed upgrade goes on to
   * normal routing; on Node that only holds where `shouldUpgradeCallback` exists
   * and for `h2c` (see `serverOptions`).
   */
  static bindUpgrades<Type extends NodeRuntime>(adapter: Adapter<Type>, server: Server): () => void {
    const registry = adapter.upgrades
    const listener = (raw: IncomingMessage, socket: Duplex, head: Buffer) => {
      socket.on('error', (err) => {
        adapter.logger?.debug('Upgrade socket failed', { reason: err.message })
        socket.destroy()
      })
      const run = async (): Promise<boolean> => {
        const request = createNodeRequest(raw, adapter.classes.get(Request))
        // The context is the same on the three runtimes (only `runtime` changes); TS does not narrow a generic `Type`.
        return adapter.upgrade({ runtime: adapter.runtime, request, raw, socket, head, server } as Parameters<Adapter<Type>['upgrade']>[0])
      }
      run()
        .then((handled) => { if (!handled) NodeServer.refuse(socket) })
        .catch((err: unknown) => {
          if (adapter.logger) adapter.logger.error('Upgrade handler failed', err)
          else console.error('Upgrade handler failed:', err)
          socket.destroy()
        })
    }

    let attached = false
    const attach = () => {
      if (attached || registry.size === 0) return
      attached = true
      server.on('upgrade', listener)
    }

    attach()
    const off = registry.onChange(attach)
    return () => {
      off()
      if (attached) server.off('upgrade', listener)
    }
  }

  /** Answers 426 on an unclaimed upgrade socket and closes it. */
  static refuse(socket: Duplex): void {
    if (socket.writable) socket.end(UPGRADE_REQUIRED, () => socket.destroy())
    else socket.destroy()
  }

  /** `server.close()` as a `Promise`; a server that was no longer listening counts as closed. */
  static closeServer(server: Server): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      server.close((err?: Error & { code?: string }) => {
        if (err && err.code !== 'ERR_SERVER_NOT_RUNNING') reject(err)
        else resolve()
      })
    })
  }
}
