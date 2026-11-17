/**
 * Prova de backpressure no Node real (fora do `bun test`, onde o pacote `ws`
 * é o shim do Bun, que não atualiza `bufferedAmount` nem chama todos os
 * callbacks de escrita). Empacotado com `bun build --target=node` e rodado com
 * `node` por test/websocket-node-drain.test.ts; imprime um JSON com o resultado.
 *
 * O cliente pausa o socket TCP, o servidor envia até `send()` devolver
 * `queued`, o cliente retoma e o `drain` da rota tem de disparar.
 */
import type { AddressInfo } from 'net'
import type { Server } from 'http'
import { WebSocket } from 'ws'
import { AsterFlow } from '../../../core/src/index'
import { adapters } from '../../../packages/adapter/src/index'
import { Method } from '../../../packages/router/src/index'
import { websocketPlugin } from '../src/index'

class NodeDrainProbe {
  static readonly FRAME = 256 * 1024
  static readonly MAX_FRAMES = 64

  readonly statuses: string[] = []
  readonly drains: number[] = []
  received = 0
  closeCode: number | undefined

  async run(): Promise<void> {
    const route = new Method({ path: '/flood' }).ws({
      open: (conn) => {
        const frame = new Uint8Array(NodeDrainProbe.FRAME)
        for (let i = 0; i < NodeDrainProbe.MAX_FRAMES; i++) {
          const status = conn.send(frame)
          this.statuses.push(status)
          if (status === 'queued') break
        }
      },
      drain: (conn) => { this.drains.push(conn.bufferedAmount) }
    })
    const app = new AsterFlow({ driver: adapters.node }).use(websocketPlugin, { maxBufferedAmount: 64 * 1024 * 1024 }).controller(route as never)
    await app.listen({ port: 0, host: '127.0.0.1' })
    const port = ((app.driver.server as Server).address() as AddressInfo).port

    const client = new WebSocket(`ws://127.0.0.1:${port}/flood`)
    const tcp = (): { pause(): void, resume(): void } => (client as unknown as { _socket: { pause(): void, resume(): void } })._socket
    const opened = new Promise<void>((resolve) => client.once('open', () => { tcp().pause(); resolve() }))
    client.on('close', (code) => { this.closeCode = code })
    client.on('message', () => { this.received++ })
    await opened
    await this.until(() => this.statuses.includes('queued') || this.statuses.length === NodeDrainProbe.MAX_FRAMES)
    const drainsWhilePaused = this.drains.length
    tcp().resume()
    await this.until(() => this.drains.length > 0 && this.received === this.statuses.length)
    client.close()
    await app.close({ force: true })
    console.log(JSON.stringify({ statuses: this.statuses, drains: this.drains, drainsWhilePaused, received: this.received }))
  }

  async until(check: () => boolean, timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`timeout: ${JSON.stringify({ statuses: this.statuses, drains: this.drains, received: this.received, closeCode: this.closeCode })}`)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }
}

await new NodeDrainProbe().run()
