import express from 'express'
import fastify from 'fastify'
import { Agent, get } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { AsterFlow, Logger } from '../../../core/src/index'
import { adapters } from '../../../packages/adapter/src/index'
import { Method } from '../../../packages/router/src/index'
import { AdapterMatrix, type MatrixRow } from './adapter-matrix'

/** Measurements of one adapter on real Node. */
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
  /** Body, path and response behaviour. */
  matrix: Record<string, MatrixRow>
}

class QuietLogger extends Logger {
  protected override write(): void {}
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })

const starters = {
  async node(slowMs: number) {
    const app = new AsterFlow({ driver: adapters.node, logger: new QuietLogger() }).controller(slow(slowMs))
    await app.listen({ port: 0, host: '127.0.0.1' })
    return app
  },
  async express(slowMs: number) {
    const app = new AsterFlow({ driver: adapters.express, logger: new QuietLogger() }).controller(slow(slowMs))
    await app.listen(express(), 0, '127.0.0.1')
    return app
  },
  async fastify(slowMs: number) {
    const app = new AsterFlow({ driver: adapters.fastify, logger: new QuietLogger() }).controller(slow(slowMs))
    await app.listen(fastify(), { port: 0, host: '127.0.0.1' })
    return app
  }
}

function slow(ms: number) {
  return new Method({ path: '/slow' }).handler(async ({ response }) => {
    await sleep(ms)
    return response.send('done')
  })
}

async function upgradeReset(name: keyof typeof starters) {
  const app = await starters[name](0)
  const { port } = app.driver.server!.address() as AddressInfo
  let upgraded = false
  app.driver.onUpgrade(async () => {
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

async function closeInFlight(name: keyof typeof starters) {
  const app = await starters[name](150)
  const { port } = app.driver.server!.address() as AddressInfo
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

async function closeBusy(name: keyof typeof starters): Promise<number> {
  const app = await starters[name](20)
  const { port } = app.driver.server!.address() as AddressInfo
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

const results: Record<string, LifecycleResult> = {}
for (const name of ['node', 'express', 'fastify'] as const) {
  results[name] = {
    ...await upgradeReset(name),
    ...await closeInFlight(name),
    busyCloseMs: await closeBusy(name),
    matrix: await AdapterMatrix.run(name)
  }
}
console.log(JSON.stringify(results))
process.exit(0)
