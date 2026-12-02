/**
 * WebSocket behaviour of the real `ws` package and real Node sockets. Under `bun test`
 * `ws` is Bun's implementation (`bufferedAmount` does not return to 0, not every write
 * callback runs). Run by test/websocket-node.test.ts; prints a JSON document.
 */
import type { Server } from 'node:http'
import { connect, type AddressInfo, type Socket } from 'node:net'
import { WebSocket } from 'ws'
import { AsterFlow, Logger, type LogLevel } from '../../../core/src/index'
import { adapters } from '../../../packages/adapter/src/index'
import { Method } from '../../../packages/router/src/index'
import { websocketPlugin, type WebSocketConfig } from '../../../plugins/websocket/src/index'

class ProbeLogger extends Logger {
  constructor(scope?: string, readonly lines: string[] = []) { super(scope) }
  protected override createChild(scope: string): this { return new ProbeLogger(scope, this.lines) as this }
  protected override write(level: LogLevel, message: string): void { this.lines.push(`${level}: ${message}`) }
}

const HANDSHAKE = 'Host: app\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n'

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function until(check: () => boolean, label: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timeout: ${label}`)
    await wait(5)
  }
}

class WebSocketProbe {
  readonly logger = new ProbeLogger()

  async listen(route: unknown, config: Partial<WebSocketConfig> = {}) {
    const app = new AsterFlow({ driver: adapters.node, logger: this.logger }).use(websocketPlugin, config)
    app.controller(route as never)
    await app.listen({ port: 0, host: '127.0.0.1' })
    return { app, port: ((app.driver.server as Server).address() as AddressInfo).port }
  }

  /** Raw client: sends a handshake and keeps what the server answers, without ever closing. */
  raw(port: number, path: string): { socket: Socket, text: () => string, closed: Promise<void> } {
    let text = ''
    const socket = connect(port, '127.0.0.1', () => socket.write(`GET ${path} HTTP/1.1\r\n${HANDSHAKE}`))
    socket.on('data', (chunk) => { text += chunk.toString('latin1') })
    socket.on('error', () => {})
    return { socket, text: () => text, closed: new Promise((resolve) => socket.on('close', () => resolve())) }
  }

  /** The client pauses its TCP socket, the server sends until `queued`, the client resumes. */
  async drain() {
    const statuses: string[] = []
    const drains: number[] = []
    let received = 0
    const { app, port } = await this.listen(new Method({ path: '/flood' }).ws({
      open: (conn) => {
        const frame = new Uint8Array(256 * 1024)
        while (statuses.length < 64 && statuses.at(-1) !== 'queued') statuses.push(conn.send(frame))
      },
      drain: (conn) => { drains.push(conn.bufferedAmount) }
    }), { maxBufferedAmount: 64 * 1024 * 1024 })
    const client = new WebSocket(`ws://127.0.0.1:${port}/flood`)
    const tcp = () => (client as unknown as { _socket: Socket })._socket
    const opened = new Promise<void>((resolve) => client.once('open', () => { tcp().pause(); resolve() }))
    client.on('message', () => { received++ })
    await opened
    await until(() => statuses.includes('queued') || statuses.length === 64, 'a queued send')
    const drainsWhilePaused = drains.length
    tcp().resume()
    await until(() => drains.length > 0 && received === statuses.length, 'drain')
    client.close()
    await app.close({ force: true })
    return { statuses, drains, drainsWhilePaused, received }
  }

  /** The client resets the connection while the asynchronous `upgrade` hook runs. */
  async reset() {
    let entered = false
    let opened = 0
    let release = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const { app, port } = await this.listen(new Method({ path: '/slow' }).ws({
      async upgrade() { entered = true; await gate; return true },
      open() { opened++ }
    }))
    const client = this.raw(port, '/slow')
    await until(() => entered, 'the upgrade hook')
    client.socket.resetAndDestroy()
    await wait(50)
    release()
    await wait(50)
    const size = app.websocket.size
    await app.close({ force: true })
    return { opened, size }
  }

  /** `close()` with a peer that ignores the close frame, a pending handshake and a late one. */
  async shutdown() {
    let pending = false
    let release = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const { app, port } = await this.listen(new Method({ path: '/:kind' }).ws({
      async upgrade(request) {
        if (request.url.getPathname() === '/pending') { pending = true; await gate }
        return true
      }
    }), { closeTimeout: 300 })
    const ignoring = this.raw(port, '/stay')
    await until(() => app.websocket.size === 1, 'the first connection')
    const waiting = this.raw(port, '/pending')
    await until(() => pending, 'the pending handshake')
    const started = Date.now()
    const closing = app.close()
    await wait(50)
    const late = this.raw(port, '/late')
    await wait(50)
    release()
    await closing
    const elapsed = Date.now() - started
    await Promise.all([ignoring.closed, waiting.closed, late.closed])
    const status = (text: string) => text.slice(0, 12)
    return { ignoring: status(ignoring.text()), pending: status(waiting.text()), late: status(late.text()), size: app.websocket.size, elapsed }
  }

  /** A frame over the limit is the client's fault: no error log, and the route is told. */
  async oversized() {
    const errors: string[] = []
    const closes: number[] = []
    const { app, port } = await this.listen(new Method({ path: '/small' }).ws({
      maxPayload: 4,
      error(_conn, error) { errors.push(error.message) },
      close(_conn, code) { closes.push(code) }
    }))
    const before = this.logger.lines.length
    const client = new WebSocket(`ws://127.0.0.1:${port}/small`)
    client.on('open', () => client.send('too long'))
    const code = await new Promise<number>((resolve) => client.on('close', resolve))
    await until(() => closes.length === 1, 'the close hook')
    const log = this.logger.lines.slice(before)
    await app.close({ force: true })
    return { code, errors, closes, log }
  }
}

const probe = new WebSocketProbe()
console.log(JSON.stringify({ drain: await probe.drain(), reset: await probe.reset(), shutdown: await probe.shutdown(), oversized: await probe.oversized() }))
