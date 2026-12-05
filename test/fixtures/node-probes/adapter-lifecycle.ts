import { Agent, get } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { AsterFlow, Logger } from '../../../core/src/index'
import { Method } from '../../../packages/router/src/index'
import { AdapterMatrix, type MatrixRow } from './adapter-matrix'
import { on, nodeServer } from '../../helpers/runtime'

/** Measurements of the Node adapter on real Node. */
export interface LifecycleResult {
  /** Status answered after a client reset its upgrade while the handler was pending. */
  afterReset: number
  /** The pending handler really ran before the reset. */
  upgraded: boolean
  /** `close()` time (ms) with one keep-alive request in flight. */
  closeMs: number
  /** `Connection` header of that in-flight response. */
  connection: string | undefined
  /** `close()` time (ms) while a keep-alive client keeps sending requests. */
  busyCloseMs: number
  /** Runtime picked by a plain `new AsterFlow()`. */
  runtime: string
  /** Body, path and response behaviour. */
  matrix: Record<string, MatrixRow>
}

class QuietLogger extends Logger {
  protected override write(): void {}
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })

async function start(slowMs: number) {
  const app = on(new AsterFlow({ logger: new QuietLogger() }), 'node').controller(slow(slowMs))
  await app.listen({ port: 0, hostname: '127.0.0.1' })
  return app
}

function slow(ms: number) {
  return new Method({ path: '/slow' }).handler(async ({ response }) => {
    await sleep(ms)
    return response.send('done')
  })
}

async function upgradeReset() {
  const app = await start(0)
  const { port } = nodeServer(app).address() as AddressInfo
  let upgraded = false
  app.adapter.onUpgrade(async () => {
    upgraded = true
    await sleep(60)
    return false
  })
  const socket = connect(port, '127.0.0.1')
  socket.on('error', () => undefined)
  socket.write('GET /ws HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n')
  await sleep(25)
  socket.resetAndDestroy()
  await sleep(80)
  const afterReset = (await fetch(`http://127.0.0.1:${port}/slow`)).status
  await app.close({ force: true })
  return { upgraded, afterReset }
}

async function timeClose(app: { close(options: { graceMs: number }): Promise<void> }): Promise<number> {
  const start = performance.now()
  await app.close({ graceMs: 4000 })
  return performance.now() - start
}

async function closeInFlight() {
  const app = await start(150)
  const { port } = nodeServer(app).address() as AddressInfo
  const agent = new Agent({ keepAlive: true, maxSockets: 1 })
  const connection = new Promise<string | undefined>((resolve, reject) => {
    get({ port, host: '127.0.0.1', path: '/slow', agent }, (res) => {
      res.resume()
      res.once('end', () => resolve(res.headers.connection))
    }).on('error', reject)
  })
  await sleep(50)
  const [closeMs, header] = await Promise.all([timeClose(app), connection])
  agent.destroy()
  return { closeMs, connection: header }
}

async function closeBusy(): Promise<number> {
  const app = await start(20)
  const { port } = nodeServer(app).address() as AddressInfo
  const agent = new Agent({ keepAlive: true, maxSockets: 1 })
  let running = true
  const loop = async (): Promise<void> => {
    while (running) {
      await new Promise<void>((resolve) => {
        get({ port, host: '127.0.0.1', path: '/slow', agent }, (res) => {
          res.resume()
          res.once('close', resolve)
        }).on('error', () => setTimeout(resolve, 5))
      })
    }
  }
  const client = loop()
  await sleep(60)
  const elapsed = await timeClose(app)
  running = false
  await client
  agent.destroy()
  return elapsed
}

const result: LifecycleResult = {
  ...await upgradeReset(),
  ...await closeInFlight(),
  busyCloseMs: await closeBusy(),
  runtime: new AsterFlow({ logger: new QuietLogger() }).runtime,
  matrix: await AdapterMatrix.run('node')
}
console.log(JSON.stringify(result))
process.exit(0)
