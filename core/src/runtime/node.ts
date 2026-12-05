import { DisconnectSignal, HeaderMap, Request as AsterRequest, requestTarget, Runtime } from '@asterflow/request'
import { createServer, type IncomingMessage, type Server, type ServerOptions, type ServerResponse } from 'http'
import type { Duplex } from 'stream'
import type { TLSSocket } from 'tls'
import type { ListenOptions, ServerHandle } from '../types/runtime'
import { DEFAULT_GRACE_MS, type Adapter } from './index'
import { MessageBody } from './MessageBody'

/** Raw response for an upgrade no handler took over (the socket did not go through Node's HTTP). */
const UPGRADE_REQUIRED = 'HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'

/** How often (ms) a closing server drops the keep-alive connections that became idle. */
const IDLE_SWEEP_MS = 50

/**
 * Serves the app with `http.createServer`.
 *
 * On Node with `shouldUpgradeCallback` (24.9+), only a request a handler can take over
 * becomes an `'upgrade'` event: with handlers registered and a protocol other than
 * `h2c` (`curl --http2` sends it over plain HTTP). The rest goes through normal
 * routing, as on Bun. Versions without the option ignore it.
 *
 * @param adapter - Adapter of the app.
 * @param options - Port and interface.
 * @returns The running server, once it listens.
 */
export function serve(adapter: Adapter, { port, hostname }: ListenOptions): Promise<ServerHandle> {
  const RequestClass = adapter.classes.get(AsterRequest)
  // Node 24.9+ (older versions ignore it); declared here because older `@types/node` lacks it.
  const options: ServerOptions & { shouldUpgradeCallback?: (raw: IncomingMessage) => boolean } = {
    shouldUpgradeCallback: (raw) => adapter.upgrades.size > 0 && !isH2c(raw)
  }
  const server = createServer(options, (raw, output) => {
    return adapter.dispatch(request(raw, RequestClass, output), (response) => {
      if (adapter.closing) endConnection(output)
      return response.toServerResponse(output)
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen({ port, host: hostname }, () => {
      server.off('error', reject)
      // Without a listener, a later server error would crash the process.
      server.on('error', (err) => adapter.logger.error('HTTP server error', err))
      resolve(handle(adapter, server))
    })
  })
}

/** `true` for `Upgrade: h2c` (cleartext HTTP/2, which AsterFlow does not treat as an upgrade). */
function isH2c(raw: IncomingMessage): boolean {
  return /^\s*h2c\s*$/i.test(String(raw.headers.upgrade ?? ''))
}

/**
 * Tells the client not to reuse the connection of a response sent while the
 * server is closing: a keep-alive client would otherwise hold `close()` open.
 */
function endConnection(output: ServerResponse): void {
  if (!output.headersSent) output.setHeader('Connection', 'close')
}

/**
 * `ServerHandle` of an `http.Server`. `stop` closes the server and detaches the
 * upgrade listener; requests that arrive meanwhile are answered with `Connection:
 * close` and connections are dropped as they become idle. With `force`, destroys every
 * accepted socket, including in-flight requests and upgraded sockets
 * (Bun's `node:http` `closeAllConnections()` does not drop in-flight
 * requests, so the sockets are tracked here).
 */
function handle(adapter: Adapter, server: Server): ServerHandle {
  const detach = bindUpgrades(adapter, server)
  const sockets = new Set<Duplex>()
  const track = (socket: Duplex) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  }
  server.on('connection', track)

  return {
    server,
    async stop({ force, graceMs = DEFAULT_GRACE_MS }) {
      detach()
      const refuseReuse = (_raw: IncomingMessage, output: ServerResponse) => endConnection(output)
      server.prependListener('request', refuseReuse)
      const closing = new Promise<void>((resolve, reject) => {
        // A server that was no longer listening counts as closed.
        server.close((err?: Error & { code?: string }) => err && err.code !== 'ERR_SERVER_NOT_RUNNING' ? reject(err) : resolve())
      })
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
 * uncaught exception.
 *
 * @returns The function that detaches it.
 */
function bindUpgrades(adapter: Adapter, server: Server): () => void {
  const RequestClass = adapter.classes.get(AsterRequest)
  const listener = (raw: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', (err) => {
      adapter.logger.debug('Upgrade socket failed', { reason: err.message })
      socket.destroy()
    })
    const run = async () => adapter.upgrade({ runtime: Runtime.Node, request: request(raw, RequestClass), raw, socket, head, server })
    run()
      .then((handled) => { if (!handled) refuse(socket) })
      .catch((err: unknown) => {
        adapter.logger.error('Upgrade handler failed', err)
        socket.destroy()
      })
  }

  let attached = false
  const attach = () => {
    if (attached || adapter.upgrades.size === 0) return
    attached = true
    server.on('upgrade', listener)
  }

  attach()
  const off = adapter.upgrades.onChange(attach)
  return () => {
    off()
    if (attached) server.off('upgrade', listener)
  }
}

/** Answers 426 on an unclaimed upgrade socket and closes it. */
function refuse(socket: Duplex): void {
  if (socket.writable) socket.end(UPGRADE_REQUIRED, () => socket.destroy())
  else socket.destroy()
}

/**
 * `AsterRequest` over Node's `IncomingMessage`.
 *
 * @param request - Incoming message.
 * @param Ctor - Request class of the app (with mixins); default `Request`.
 * @param output - Response of the message; with it `request.signal` aborts when the client disconnects.
 */
export function request(request: IncomingMessage, Ctor: typeof AsterRequest = AsterRequest, output?: ServerResponse): AsterRequest<Runtime.Node> {
  const body = new MessageBody(request, output)
  let method: string | undefined
  const instance: AsterRequest<Runtime.Node> = new Ctor<Runtime.Node>(request, {
    getBody: (options) => body.read(instance, options),
    getBodySize: () => body.size,
    getBodyStream: () => body.stream(instance),
    getProtocol: () => (request.socket as TLSSocket | undefined)?.encrypted ? 'https' : 'http',
    getIp: () => request.socket?.remoteAddress,
    ...(output ? { getSignal: () => DisconnectSignal.from(output, request) } : {}),
    getHeaders: () => HeaderMap.flatten(request.headers),
    // No `rawHeaders` (structural/mock request): `AsterRequest` falls back to `getHeaders()`.
    ...(request.rawHeaders ? { getRawHeaders: () => HeaderMap.pairs(request.rawHeaders) } : {}),
    getTarget: () => requestTarget(request.url),
    // Uppercased once: llhttp already sends uppercase, structural requests may not.
    getMethod: () => method ??= (request.method || 'GET').toUpperCase()
  })
  return instance
}
