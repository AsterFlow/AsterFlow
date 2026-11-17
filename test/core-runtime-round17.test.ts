import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import express from 'express'
import fastify from 'fastify'
import { readlinkSync, writeFileSync, mkdtempSync, rmSync } from 'fs'
import type { Server as HttpServer } from 'http'
import type { AddressInfo } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import { AsterFlow, Logger } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import type { AnyAdapter } from '../packages/adapter/src/types/adapter'
import { Mixin, Plugin, PluginState } from '../packages/plugin/src/index'
import { BodyLimit, BodyTooLargeError, createBunRequest, Request } from '../packages/request/src/index'
import { AsterResponse, FileBody, type HeaderLine } from '../packages/response/src/index'
import { Method } from '../packages/router/src/index'

class QuietLogger extends Logger {
  override info() {}
  override warn() {}
  override error() {}
}

type App = { listen: (...args: never[]) => Promise<void>, close(options?: { force?: boolean, graceMs?: number }): Promise<void>, driver: AnyAdapter, classes: AsterFlow['classes'] }
type Runtime = 'node' | 'bun' | 'express' | 'fastify'
const RUNTIMES = ['node', 'bun', 'express', 'fastify'] as const
const apps: App[] = []
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close({ force: true })
})

async function serve(runtime: Runtime, build: (app: AsterFlow) => unknown, options: { maxBodyBytes?: number } = {}): Promise<{ url: string, app: App }> {
  const base = new AsterFlow({ driver: adapters[runtime] as AnyAdapter, logger: new QuietLogger(), ...options })
  const app = (build(base) ?? base) as unknown as App
  apps.push(app)
  if (runtime === 'node') await Reflect.apply(app.listen, app, [{ port: 0, host: '127.0.0.1' }])
  if (runtime === 'express') await Reflect.apply(app.listen, app, [express(), 0, '127.0.0.1'])
  if (runtime === 'fastify') await Reflect.apply(app.listen, app, [fastify(), { port: 0, host: '127.0.0.1' }, () => {}])
  if (runtime === 'bun') {
    await Reflect.apply(app.listen, app, [{ port: 0, hostname: '127.0.0.1' }])
    return { url: (app.driver.server as unknown as Bun.Server<unknown>).url.origin, app }
  }
  return { url: `http://127.0.0.1:${((app.driver.server as HttpServer).address() as AddressInfo).port}`, app }
}

const chunked = (text: string) => new ReadableStream<Uint8Array>({
  start(controller) {
    const bytes = new TextEncoder().encode(text)
    controller.enqueue(bytes.subarray(0, 4))
    controller.enqueue(bytes.subarray(4))
    controller.close()
  }
})

describe('item 4: per-call getBody({ maxBytes }) is not cached and does not poison', () => {
  for (const runtime of RUNTIMES) {
    for (const mode of ['content-length', 'chunked'] as const) {
      test(`${runtime} (${mode}): concurrent plain getBody() resolves; later calls resolve`, async () => {
        const route = new Method({ path: '/b', methods: ['post'] }).handler(async ({ request, response }) => {
          const [limited, plain] = await Promise.allSettled([request.getBody({ maxBytes: 5 }), request.getBody()])
          const again = await request.getBody()
          const limitedAgain = await Promise.resolve(request.getBody({ maxBytes: 5 })).then(() => 'ok', (err: unknown) => BodyTooLargeError.is(err) && err.perCall ? 'perCall' : 'other')
          return response.success({
            limited: limited.status === 'rejected' && BodyTooLargeError.is(limited.reason) && limited.reason.perCall ? 'perCall' : limited.status,
            plain: plain.status === 'fulfilled' ? plain.value : 'rejected',
            again,
            limitedAgain
          })
        })
        const { url } = await serve(runtime, (app) => app.controller(route), { maxBodyBytes: 1000 })
        const text = 'hello world, more than five bytes'
        const res = await fetch(`${url}/b`, {
          method: 'POST',
          headers: { 'content-type': 'text/plain' },
          body: mode === 'chunked' ? chunked(text) : text,
          duplex: 'half'
        } as RequestInit)
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ limited: 'perCall', plain: text, again: text, limitedAgain: 'perCall' })
      })
    }
  }
})

describe('item 4: HeaderLine after the headers were flushed', () => {
  for (const runtime of RUNTIMES) {
    test(`${runtime}: replace/remove return false, add throws, CR/LF is rejected at call time`, async () => {
      let line: HeaderLine | undefined
      const seen: Record<string, unknown> = {}
      let finished!: () => void
      const final = new Promise<void>((resolve) => { finished = resolve })
      const route = new Method({ path: '/h', methods: ['get'] }).handler(({ response }) => {
        line = response.addHeaderLine('X-Line', 'a')
        try { response.addHeaderLine('X-Bad', 'a\r\nInjected: 1') } catch (err) { seen.addCrlf = (err as Error).name }
        try { line.replace('b\nc') } catch (err) { seen.replaceCrlf = (err as Error).name }
        return response.success('ok')
      })
      const plugin = Plugin.create({ name: 'flush' }).on('onFinal', ({ response }) => {
        seen.committed = response.committed
        seen.replace = line?.replace('late')
        seen.remove = line?.remove()
        try { response.addHeaderLine('X-Late', 'x') } catch (err) { seen.addAfter = (err as Error).name }
        try { line?.replace('x\r\ny') } catch (err) { seen.replaceCrlfAfter = (err as Error).name }
        finished()
      })
      const { url } = await serve(runtime, (app) => app.use(plugin).controller(route))
      const res = await fetch(`${url}/h`)
      expect(res.headers.get('x-line')).toBe('a')
      expect(res.headers.get('injected')).toBeNull()
      await res.text()
      await final
      expect(seen).toEqual({ addCrlf: 'TypeError', replaceCrlf: 'TypeError', committed: true, replace: false, remove: false, addAfter: 'TypeError', replaceCrlfAfter: 'TypeError' })
    })
  }
})

describe('item 4: setCookie 2-arg vs 3-arg precedence; replaceCookie is the opt-in replacement', () => {
  for (const runtime of RUNTIMES) {
    test(`${runtime}`, async () => {
      const route = new Method({ path: '/c', methods: ['get'] }).handler(({ request, response }) => {
        const order = request.getHeaders()['x-order']
        if (order === 'two-then-three') response.setCookie('a', '1').setCookie('a', '2', { httpOnly: true })
        if (order === 'three-then-two') response.setCookie('a', '2', { httpOnly: true }).setCookie('a', '1')
        if (order === 'path-then-two') response.setCookie('a', '2', { path: '/x' }).setCookie('a', '1')
        if (order === 'three-then-replace') response.setCookie('a', '2', { httpOnly: true }).replaceCookie('a', '1')
        if (order === 'path-then-replace') response.setCookie('a', '2', { path: '/x' }).replaceCookie('a', '1')
        return response.success('ok')
      })
      const { url } = await serve(runtime, (app) => app.controller(route))
      const cookies = async (order: string) => (await fetch(`${url}/c`, { headers: { 'x-order': order } })).headers.getSetCookie()
      expect(await cookies('two-then-three')).toEqual(['a=2; HttpOnly'])
      // Comportamento de sempre: a forma de 2 argumentos não remove a linha com atributos.
      expect((await cookies('three-then-two')).sort()).toEqual(['a=1', 'a=2; HttpOnly'])
      expect((await cookies('path-then-two')).sort()).toEqual(['a=1', 'a=2; Path=/x'])
      expect(await cookies('three-then-replace')).toEqual(['a=1'])
      expect((await cookies('path-then-replace')).sort()).toEqual(['a=1', 'a=2; Path=/x'])
    })
  }
})

describe('item 4: Mixin.context for user subclasses and upgrade() in a real app', () => {
  test('both resolve the owning plugin context of the app', async () => {
    const owner = Plugin.create({ name: 'owner17' }).config({ n: 17 })
    owner.mixin(Mixin.into(AsterResponse).add({ owner17() { return 1 } }))
    const { app } = await serve('bun', (base) => base.use(owner))
    const Compiled = app.classes.get(AsterResponse)
    class UserResponse extends Compiled {}
    expect(Mixin.context(new UserResponse(), owner)).toEqual({ n: 17 })
    expect(Mixin.context(app.classes.upgrade(new AsterResponse()), owner)).toEqual({ n: 17 })
    expect(Mixin.context(new AsterResponse(), owner)).toBeUndefined()
  })
})

describe('item 8: PluginState per app and per plugin', () => {
  test('beforeInitialize state is visible in onRequest; two apps are isolated', async () => {
    let boots = 0
    const plugin = Plugin.create({ name: 'stateful' })
      .state<{ boot: number, hits: number }>()
      .on('beforeInitialize', (_app, _context, _logger, state) => { state.set('boot', ++boots) })
      .on('onRequest', ({ state, response }) => response.success({ boot: state.get('boot'), hits: state.set('hits', (state.get('hits') ?? 0) + 1) }))
    const first = await serve('bun', (app) => app.use(plugin))
    const second = await serve('node', (app) => app.use(plugin))
    expect(await (await fetch(`${first.url}/x`)).json()).toEqual({ boot: 1, hits: 1 })
    expect(await (await fetch(`${first.url}/x`)).json()).toEqual({ boot: 1, hits: 2 })
    expect(await (await fetch(`${second.url}/x`)).json()).toEqual({ boot: 2, hits: 1 })
  })

  test('PluginState accessors', () => {
    const state = new PluginState()
    expect(state.ensure('a', () => 1)).toBe(1)
    expect(state.ensure('a', () => 2)).toBe(1)
    expect(state.has('a')).toBe(true)
    expect(state.delete('a')).toBe(true)
    expect(state.get('a')).toBeUndefined()
  })
})

describe('item 5: response.file(FileBody) owns the fd', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aster-r17-'))
  const small = join(dir, 'small.txt')
  const big = join(dir, 'big.bin')
  writeFileSync(small, 'hello file body')
  writeFileSync(big, new Uint8Array(32 * 1024 * 1024))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  /** O fd não aponta mais para `path` (fechado; um número reaproveitado aponta para outro arquivo). */
  const released = (fd: number, path: string) => {
    try {
      return readlinkSync(`/proc/self/fd/${fd}`) !== path
    } catch {
      return true
    }
  }
  /** Espera o evento de liberação do fd (sem polling). */
  const waitClosed = async (body: FileBody | undefined) => {
    expect(body).toBeInstanceOf(FileBody)
    await body!.whenClosed
  }

  for (const runtime of RUNTIMES) {
    test(`${runtime}: released after finish, with range and Content-Length`, async () => {
      let body: FileBody | undefined
      const route = new Method({ path: '/f', methods: ['get'] }).handler(async ({ response }) => {
        body = await FileBody.open(small, { start: 6, end: 9 })
        return response.file(body, 'text/plain')
      })
      const { url } = await serve(runtime, (app) => app.controller(route))
      const res = await fetch(`${url}/f`)
      expect(res.headers.get('content-type')).toBe('text/plain')
      expect(await res.text()).toBe('file')
      await waitClosed(body)
      expect(body?.closed).toBe(true)
      expect(released(body!.fd, small)).toBe(true)
    })

    test(`${runtime}: released when the body is replaced before sending`, async () => {
      let body: FileBody | undefined
      const route = new Method({ path: '/r', methods: ['get'] }).handler(async ({ response }) => {
        body = await FileBody.open(small)
        response.file(body)
        return response.success('replaced')
      })
      const { url } = await serve(runtime, (app) => app.controller(route))
      expect(await (await fetch(`${url}/r`)).text()).toBe('replaced')
      await waitClosed(body)
      expect(body?.closed).toBe(true)
    })
  }

  for (const runtime of RUNTIMES) {
    test(`${runtime}: released when the handler throws after response.file()`, async () => {
      let body: FileBody | undefined
      const route = new Method({ path: '/t', methods: ['get'] }).handler(async ({ response }) => {
        body = await FileBody.open(small)
        response.file(body)
        throw new Error('boom after file')
      })
      const { url } = await serve(runtime, (app) => app.controller(route))
      const res = await fetch(`${url}/t`)
      expect(res.status).toBe(500)
      await res.text()
      await waitClosed(body)
      expect(body?.closed).toBe(true)
      expect(released(body!.fd, small)).toBe(true)
    })

    test(`${runtime}: released after a client abort`, async () => {
      let body: FileBody | undefined
      const route = new Method({ path: '/a', methods: ['get'] }).handler(async ({ response }) => {
        body = await FileBody.open(big)
        return response.file(body)
      })
      const { url } = await serve(runtime, (app) => app.controller(route))
      const controller = new AbortController()
      const res = await fetch(`${url}/a`, { signal: controller.signal })
      const reader = res.body!.getReader()
      await reader.read()
      controller.abort()
      await reader.cancel().catch(() => undefined)
      await waitClosed(body)
      expect(body?.closed).toBe(true)
      expect(released(body!.fd, big)).toBe(true)
    })
  }

  test('HEAD releases the fd without reading', async () => {
    let body: FileBody | undefined
    const route = new Method({ path: '/h', methods: ['get', 'head'] }).handler(async ({ response }) => {
      body = await FileBody.open(small)
      return response.file(body)
    })
    const { url } = await serve('node', (app) => app.controller(route))
    const res = await fetch(`${url}/h`, { method: 'HEAD' })
    expect(res.headers.get('content-length')).toBe('15')
    await waitClosed(body)
    expect(body?.closed).toBe(true)
  })
})

describe('item 1: Bun close() is bounded by default', () => {
  test('a default close() after a 413 from a cancelled body resolves', async () => {
    const route = new Method({ path: '/s', methods: ['post'] }).handler(async ({ request, response }) => {
      const stream = request.getBodyStream()
      await new Response(stream).arrayBuffer()
      return response.success('read')
    })
    const { app, url } = await serve('bun', (base) => base.controller(route), { maxBodyBytes: 16 })
    apps.splice(apps.indexOf(app), 1)
    const res = await fetch(`${url}/s`, { method: 'POST', body: chunked('x'.repeat(4096)), duplex: 'half' } as RequestInit)
    expect(res.status).toBe(413)
    const started = performance.now()
    await app.close()
    // Padrão do Bun: 3000 ms de prazo + até 1000 ms do stop(true), abaixo do timeout de 5 s dos hooks.
    expect(performance.now() - started).toBeLessThan(4500)
  }, 10_000)

  for (const runtime of ['node', 'express', 'fastify'] as const) {
    test(`${runtime}: close({ graceMs }) force-closes a request that never finishes`, async () => {
      let entered!: () => void
      const inside = new Promise<void>((resolve) => { entered = resolve })
      const route = new Method({ path: '/never', methods: ['get'] }).handler(async ({ response }) => {
        entered()
        await new Promise(() => {})
        return response.success('never')
      })
      const { app, url } = await serve(runtime, (base) => base.controller(route))
      apps.splice(apps.indexOf(app), 1)
      const client = fetch(`${url}/never`).then(() => 'answered', () => 'reset')
      await inside
      const started = performance.now()
      await app.close({ graceMs: 100 })
      expect(performance.now() - started).toBeLessThan(1500)
      expect(await client).toBe('reset')
    }, 10_000)
  }

  test('a handler that never resolves: close({ graceMs }) returns within graceMs + 1000 ms', async () => {
    let entered!: () => void
    const inside = new Promise<void>((resolve) => { entered = resolve })
    const route = new Method({ path: '/never', methods: ['get'] }).handler(async ({ response }) => {
      entered()
      await new Promise(() => {})
      return response.success('never')
    })
    const { app, url } = await serve('bun', (base) => base.controller(route))
    apps.splice(apps.indexOf(app), 1)
    void fetch(`${url}/never`).catch(() => undefined)
    await inside
    const started = performance.now()
    await app.close({ graceMs: 200 })
    expect(performance.now() - started).toBeLessThan(1200 + 300)
  }, 10_000)
})

describe('BodyLimit drain per app (static on the registered Request class)', () => {
  test('Request.drainCap on a subclass overrides BodyLimit.drainCap', async () => {
    class Draining extends Request { static drainCap: number | undefined = 1 << 20 }
    let cancelled = false
    let reads = 0
    let drained!: () => void
    const exhausted = new Promise<void>((resolve) => { drained = resolve })
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (++reads > 4) {
          controller.close()
          drained()
          return
        }
        controller.enqueue(new Uint8Array(8))
      },
      cancel() {
        cancelled = true
        drained()
      }
    })
    const request = createBunRequest(new globalThis.Request('http://x/', { method: 'POST', body: source, duplex: 'half' } as RequestInit), Draining as unknown as typeof Request)
    request.maxBodyBytes = 10
    expect(BodyLimit.drainCap).toBe(0)
    await expect(new Response(request.getBodyStream()).arrayBuffer()).rejects.toBeInstanceOf(BodyTooLargeError)
    await exhausted
    expect(cancelled).toBe(false)
    expect(reads).toBe(5)
  })
})

describe('item 2: function coverage leftovers', () => {
  test('Mixin.of returns a constructible named base', () => {
    class Target { hi() { return 1 } }
    const Base = Mixin.of(Target)
    expect(Base.name).toBe('TargetMixin')
    expect(new Base()).toBeInstanceOf(Base)
  })

  test('Bun close(): a failing graceful stop rejects and can be retried', async () => {
    const { app } = await serve('bun', (base) => base)
    apps.splice(apps.indexOf(app), 1)
    const server = app.driver.server as unknown as { stop(force?: boolean): Promise<void> }
    const original = server.stop.bind(server)
    let calls = 0
    server.stop = (force?: boolean) => (calls++ === 0 ? Promise.reject(new Error('stop failed')) : original(force))
    await expect(app.close()).rejects.toThrow('stop failed')
    await app.close()
    expect(calls).toBe(2)
  })
})

/**
 * Bun 1.4: o `Bun.serve` mantém o `Content-Length` de um corpo `ReadableStream`
 * só quando o stream termina no primeiro pull. Os testes abaixo fixam isso na
 * versão em que foi observado; numa versão nova do Bun eles são pulados.
 * Ao atualizar o Bun: rode-os com `test` em vez de `test.if` e, se o
 * `Content-Length` passar a sair, remova a limitação dos READMEs de response e adapter.
 */
const BUN_14 = Bun.version.startsWith('1.4.')

describe('item 7: Bun.serve keeps Content-Length only for streams finished in the first pull (Bun 1.4 limitation)', () => {
  test.if(BUN_14)('a stream that needs a second pull is sent chunked even with Content-Length', async () => {
    const net = await import('net')
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(req) {
        const two = new URL(req.url).pathname === '/two'
        return new Response(new ReadableStream({
          async pull(controller) {
            controller.enqueue(new Uint8Array(5))
            if (two) await Bun.sleep(5)
            controller.enqueue(new Uint8Array(5))
            controller.close()
          }
        }), { headers: { 'content-length': '10' } })
      }
    })
    const head = (path: string) => new Promise<string>((resolve) => {
      const socket = net.connect(server.port!, '127.0.0.1', () => socket.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`))
      let data = ''
      socket.on('data', (chunk) => { data += chunk.toString('latin1') })
      socket.on('close', () => resolve(data.split('\r\n\r\n')[0]!.toLowerCase()))
    })
    try {
      expect(await head('/one')).toContain('content-length: 10')
      // Se o Bun passar a manter o Content-Length aqui, a limitação acabou: atualizar o README do adapter.
      expect(await head('/two')).toContain('transfer-encoding: chunked')
    } finally {
      await server.stop(true)
    }
  })
})

describe('item 7: the Bun adapter with response.file(FileBody) (Bun 1.4 limitation, pinned)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aster-r17b-'))
  const file = join(dir, 'big.bin')
  writeFileSync(file, new Uint8Array(256 * 1024).fill(97))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  const rawHead = async (url: string, request: string) => {
    const net = await import('net')
    const { port, hostname } = new URL(url)
    return new Promise<string>((resolve) => {
      const socket = net.connect(Number(port), hostname, () => socket.write(request))
      let data = ''
      socket.on('data', (chunk) => { data += chunk.toString('latin1') })
      socket.on('close', () => resolve(data.split('\r\n\r\n')[0]!.toLowerCase()))
    })
  }

  test.if(BUN_14)('200 and 206 (even a 10-byte range) are chunked: the fd stream needs a second pull for EOF; HEAD keeps Content-Length', async () => {
    const route = new Method({ path: '/f', methods: ['get', 'head'] }).handler(async ({ request, response }) => {
      const partial = request.getHeaders()['x-partial'] === '1'
      const body = await FileBody.open(file, partial ? { start: 10, end: 19 } : {})
      if (partial) response.status(206 as never).setHeader('Content-Range', `bytes 10-19/${256 * 1024}`)
      return response.file(body, 'application/octet-stream')
    })
    const { url } = await serve('bun', (app) => app.controller(route))
    const get = await rawHead(url, 'GET /f HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n')
    expect(get).toStartWith('http/1.1 200')
    expect(get).toContain('transfer-encoding: chunked')
    expect(get).not.toContain('content-length')
    const head = await rawHead(url, 'HEAD /f HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n')
    expect(head).toStartWith('http/1.1 200')
    expect(head).toContain(`content-length: ${256 * 1024}`)
    const partial = await rawHead(url, 'GET /f HTTP/1.1\r\nHost: x\r\nX-Partial: 1\r\nConnection: close\r\n\r\n')
    expect(partial).toStartWith('http/1.1 206')
    expect(partial).toContain('content-range: bytes 10-19/262144')
    // Mesmo uma faixa de 10 bytes: o fs.ReadStream precisa de um segundo pull para o EOF.
    expect(partial).toContain('transfer-encoding: chunked')
    expect(partial).not.toContain('content-length')
  })
})
