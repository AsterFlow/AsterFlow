import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import type { Server as HttpServer } from 'http'
import type { AddressInfo } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import { Readable } from 'stream'
import { AsterFlow, Logger } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import type { AnyAdapter } from '../packages/adapter/src/types/adapter'
import { Plugin } from '../packages/plugin/src/index'
import { BodyLimit, BodyTooLargeError } from '../packages/request/src/index'
import { AsterResponse, FileBody } from '../packages/response/src/index'
import { Method } from '../packages/router/src/index'

class QuietLogger extends Logger {
  override info() {}
  override warn() {}
  override error() {}
}

type App = { listen: (...args: never[]) => Promise<void>, close(options?: { force?: boolean }): Promise<void>, driver: AnyAdapter }
const apps: App[] = []
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close({ force: true })
})

async function serve(runtime: 'node' | 'bun', build: (app: AsterFlow) => unknown, options: { maxBodyBytes?: number } = {}): Promise<{ url: string, app: App }> {
  const base = new AsterFlow({ driver: adapters[runtime] as AnyAdapter, logger: new QuietLogger(), ...options })
  const app = (build(base) ?? base) as unknown as App
  apps.push(app)
  if (runtime === 'bun') {
    await Reflect.apply(app.listen, app, [{ port: 0, hostname: '127.0.0.1' }])
    return { url: (app.driver.server as unknown as Bun.Server<unknown>).url.origin, app }
  }
  await Reflect.apply(app.listen, app, [{ port: 0, host: '127.0.0.1' }])
  return { url: `http://127.0.0.1:${((app.driver.server as HttpServer).address() as AddressInfo).port}`, app }
}

describe('stream bodies that will never be sent are released', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aster-r18-'))
  const file = join(dir, 'f.txt')
  writeFileSync(file, 'hello')
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  test('a FileBody on a different AsterResponse returned by the handler is closed', async () => {
    let body: FileBody | undefined
    const route = new Method({ path: '/other', methods: ['get'] }).handler(async ({ response }) => {
      body = await FileBody.open(file)
      const other = new AsterResponse().file(body)
      response.success('sent')
      return other
    })
    const { url } = await serve('node', (app) => app.controller(route))
    expect(await (await fetch(`${url}/other`)).text()).toBe('sent')
    await body!.whenClosed
    expect(body!.closed).toBe(true)
  })

  test('the same response returned by the handler keeps its FileBody and sends it', async () => {
    const route = new Method({ path: '/same', methods: ['get'] }).handler(async ({ response }) => response.file(await FileBody.open(file)))
    const { url } = await serve('node', (app) => app.controller(route))
    expect(await (await fetch(`${url}/same`)).text()).toBe('hello')
  })

  test('a Readable body is destroyed when the handler throws', async () => {
    const source = Readable.from(['never'])
    const route = new Method({ path: '/readable', methods: ['get'] }).handler(({ response }) => {
      response.stream(source)
      throw new Error('boom')
    })
    const { url } = await serve('node', (app) => app.controller(route))
    expect((await fetch(`${url}/readable`)).status).toBe(500)
    expect(source.destroyed).toBe(true)
  })

  test('a ReadableStream body is cancelled when an onResponse hook throws', async () => {
    let cancelled = false
    const source = new ReadableStream({ cancel() { cancelled = true } })
    const plugin = Plugin.create({ name: 'throws-r18' }).on('onResponse', () => { throw new Error('hook boom') })
    const route = new Method({ path: '/web', methods: ['get'] }).handler(({ response }) => response.stream(source))
    const { url } = await serve('node', (app) => app.use(plugin).controller(route))
    expect((await fetch(`${url}/web`)).status).toBe(500)
    expect(cancelled).toBe(true)
  })
})

describe('Bun: a default close() after a cancelled-body 413 is prompt', () => {
  const previous = BodyLimit.drainCap
  afterEach(() => { BodyLimit.drainCap = previous })

  // Guarda de regressão: se um Bun futuro voltar a segurar o `stop(false)` aqui,
  // o close() cai no prazo de 3000 ms e o teste falha (em vez de esconder o atraso).
  for (const drainCap of [0, 1024]) {
    test(`drainCap=${drainCap}: resolves well under graceMs`, async () => {
      BodyLimit.drainCap = drainCap
      const route = new Method({ path: '/raw', methods: ['post'] }).extend({ rawBody: true }).handler(async ({ request, response }) => {
        try {
          return response.success(await new Response(request.getBodyStream()).text())
        } catch (err) {
          return response.status(413).send(BodyTooLargeError.is(err) ? 'too large' : 'other')
        }
      })
      const { app, url } = await serve('bun', (base) => base.controller(route), { maxBodyBytes: 8 })
      apps.splice(apps.indexOf(app), 1)
      const res = await fetch(`${url}/raw`, {
        method: 'POST',
        body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('12345')); c.enqueue(new TextEncoder().encode('67890')); c.close() } }),
        duplex: 'half',
        signal: AbortSignal.timeout(3000)
      } as RequestInit)
      expect(await res.text()).toBe('too large')
      const started = performance.now()
      await app.close()
      expect(performance.now() - started).toBeLessThan(1000)
    })
  }
})
