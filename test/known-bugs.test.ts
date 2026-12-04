import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import type { Server as HttpServer } from 'http'
import type { AddressInfo } from 'net'
import { Readable } from 'stream'
import { AsterFlow, Logger } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import type { AnyAdapter } from '../packages/adapter/src/types/adapter'
import { ClassRegistry, Mixin, Plugin } from '../packages/plugin/src/index'
import { AsterRequest } from '../packages/request/src/index'
import { AsterResponse } from '../packages/response/src/index'
import { Method } from '../packages/router/src/index'
import { treePath } from '../packages/router/src/utils/path'
import { RoutePath } from '../plugins/openapi/src/controllers/RoutePath'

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

type Options = ConstructorParameters<typeof AsterFlow>[0]
async function serve(runtime: 'node' | 'bun', build: (app: AsterFlow) => unknown, options: Options = {}): Promise<string> {
  const app = build(new AsterFlow({ driver: adapters[runtime] as AnyAdapter, logger: new QuietLogger(), ...options })) as App
  apps.push(app)
  await Reflect.apply(app.listen, app, [runtime === 'bun' ? { port: 0, hostname: '127.0.0.1' } : { port: 0, host: '127.0.0.1' }])
  if (runtime === 'bun') return (app.driver.server as unknown as Bun.Server<unknown>).url.origin
  return `http://127.0.0.1:${((app.driver.server as HttpServer).address() as AddressInfo).port}`
}

describe('an async inject(before) on a synchronous method', () => {
  class Vault {
    name() { return 'vault' }
    async read() { return 'secret' }
  }
  const vaultWith = (mixin: Mixin<Vault>) => {
    const classes = new ClassRegistry()
    classes.register(mixin as unknown as Mixin, 'test')
    return new (classes.get(Vault))()
  }

  // Without the fix the rejection is unhandled: it fails this file here and ends a Node process.
  for (const [name, callback, reason] of [
    ['that resolves', async () => {}, 'which is synchronous'],
    ['that rejects', async () => { throw new Error('denied') }, 'denied']
  ] as const) {
    test(`${name} is logged when the caller does not await`, async () => {
      const log = spyOn(console, 'error').mockImplementation(() => {})
      try {
        vaultWith(Mixin.into(Vault).inject('name', 'before', callback as never)).name()
        await Bun.sleep(5)
        expect(log).toHaveBeenCalledTimes(1)
        expect(String(log.mock.calls[0]?.[0])).toContain('Vault.name()')
        expect(String(log.mock.calls[0]?.[1])).toContain(reason)
      } finally {
        log.mockRestore()
      }
    })
  }

  test('a method known to return a promise only rejects, also under around()', async () => {
    const log = spyOn(console, 'error').mockImplementation(() => {})
    class Lazy {
      load(): Promise<string> { return Promise.resolve('loaded') }
      async read() { return 'secret' }
    }
    try {
      let fail = false
      const classes = new ClassRegistry()
      const reject = async () => { if (fail) throw new Error('denied') }
      classes.register(Mixin.into(Lazy).inject('load', 'before', reject).inject('read', 'before', reject).around('read', (proceed) => proceed()) as unknown as Mixin, 'test')
      const lazy = new (classes.get(Lazy))()
      expect(await lazy.load()).toBe('loaded')
      fail = true
      await expect(lazy.load()).rejects.toThrow('denied')
      await expect(lazy.read()).rejects.toThrow('denied')
      await Bun.sleep(5)
      expect(log).not.toHaveBeenCalled()
    } finally {
      log.mockRestore()
    }
  })

  test('a synchronous overwrite of an async method is logged', async () => {
    const log = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const mixin = Mixin.into(Vault).overwrite('read', (() => 'now') as never).inject('read', 'before', async () => { throw new Error('denied') })
      void vaultWith(mixin).read()
      await Bun.sleep(5)
      expect(String(log.mock.calls[0]?.[1])).toContain('denied')
    } finally {
      log.mockRestore()
    }
  })

  test('an async method only rejects', async () => {
    const log = spyOn(console, 'error').mockImplementation(() => {})
    try {
      await expect(vaultWith(Mixin.into(Vault).inject('read', 'before', async () => { throw new Error('denied') })).read()).rejects.toThrow('denied')
      await Bun.sleep(5)
      expect(log).not.toHaveBeenCalled()
    } finally {
      log.mockRestore()
    }
  })
})

describe('replaceBody() keeps the Content-Type that followed from the old body', () => {
  const typeOf = (response: AsterResponse) => response.serialize().headers.get('content-type')
  const stream = () => new Response('x').body!
  for (const [body, type] of [[{ a: 1 }, 'application/json'], ['text', 'text/plain'], [new Uint8Array(1), 'application/octet-stream']] as const) {
    test(type, () => {
      expect(typeOf(new AsterResponse().send(body as never).replaceBody(stream()))).toBe(type)
      expect(typeOf(new AsterResponse().send(body as never).replaceBody(new Uint8Array(2)))).toBe(type)
      expect(typeOf(new AsterResponse().send(body as never).replaceBody('new'))).toBe(type)
    })
  }

  test('an explicit type wins and a later send() describes its own body', () => {
    expect(typeOf(new AsterResponse().send({ a: 1 } as never).replaceBody('a', { contentType: 'text/csv' }))).toBe('text/csv')
    expect(typeOf(new AsterResponse().send({ a: 1 } as never).setHeader('Content-Type', 'application/problem+json').replaceBody('{}'))).toBe('application/problem+json')
    expect(typeOf(new AsterResponse().send({ a: 1 } as never).replaceBody(stream()).send('text' as never))).toBe('text/plain')
    expect(typeOf(new AsterResponse().send({ a: 1 } as never).replaceBody('{}').send('text' as never))).toBe('text/plain')
  })

  test('several rewrites still count as automatic, and a new stream has its own type', () => {
    const twice = () => new AsterResponse().send({ a: 1 } as never).replaceBody('1').replaceBody('2')
    expect(typeOf(twice())).toBe('application/json')
    expect(twice().send('text' as never).serialize()).toMatchObject({ body: 'text' })
    expect(typeOf(twice().send('text' as never))).toBe('text/plain')
    expect(typeOf(twice().stream(stream()))).toBe('application/octet-stream')
    expect(typeOf(twice().replaceBody(stream()).replaceBody(stream()))).toBe('application/json')
  })

  test('204 and 304 get no type from the old body', () => {
    expect(typeOf(new AsterResponse().notModified().replaceBody('x'))).toBeNull()
    expect(typeOf(new AsterResponse().send({ a: 1 } as never).replaceBody('x').status(204 as never))).toBeNull()
    expect(typeOf(new AsterResponse().send('a' as never).setHeader('Content-Type', 'text/css').status(304 as never))).toBe('text/css')
  })

  test('a type set by hand stays, even when it equals the automatic one', () => {
    const rewritten = () => new AsterResponse().send('a' as never).replaceBody('b')
    expect(typeOf(rewritten().setHeader('content-type', 'text/plain').status(304 as never))).toBe('text/plain')
    expect(typeOf(rewritten().setHeaders({ 'X-A': '1', 'Content-Type': 'text/plain' }).send({ a: 1 } as never))).toBe('text/plain')
    expect(typeOf(rewritten().setHeader('X-A', '1').send({ a: 1 } as never))).toBe('application/json')
  })

  test('JSON text is not encoded again', () => {
    const response = new AsterResponse().json({ a: 1 } as never).replaceBody('{"a":2}')
    expect(response.serialize().body).toBe('{"a":2}')
    expect(response.json('{"a":2}' as never).serialize().body).toBe('"{\\"a\\":2}"')
  })
})

for (const runtime of ['node', 'bun'] as const) {
  describe(runtime, () => {
    test('HEAD has the Content-Length of a GET whose body a serialize() mixin changed', async () => {
      const longer = Mixin.into(AsterResponse).around('serialize', (proceed) => {
        const outgoing = proceed()
        if (typeof outgoing.body === 'string') outgoing.body += ' and more'
        return outgoing
      })
      const url = await serve(runtime, (app) => app
        .use(Plugin.create({ name: 'longer' }).mixin(longer))
        .controller(new Method({ path: '/' }).handler(({ response }) => response.send('text'))))
      const get = await fetch(url)
      const head = await fetch(url, { method: 'HEAD' })
      expect(await get.text()).toBe('text and more')
      expect(await head.text()).toBe('')
      expect(head.headers.get('content-length')).toBe('13')
    })

    test('HEAD closes the stream a serialize() mixin wrapped', async () => {
      const opened: Readable[] = []
      const wrap = Mixin.into(AsterResponse).around('serialize', (proceed) => {
        const outgoing = proceed()
        const source = outgoing.body as unknown as Readable
        outgoing.body = (async function* () { yield* source })() as never
        return outgoing
      })
      const url = await serve(runtime, (app) => app
        .use(Plugin.create({ name: 'wrap' }).mixin(wrap))
        .controller(new Method({ path: '/' }).handler(({ response }) => {
          const source = Readable.from(['a', 'b'])
          opened.push(source)
          return response.stream(source)
        })))
      expect(await (await fetch(url)).text()).toBe('ab')
      await (await fetch(url, { method: 'HEAD' })).text()
      await Bun.sleep(10)
      expect(opened.map(({ destroyed }) => destroyed)).toEqual([true, true])
    })

    test('HEAD ends when the stream never finishes closing', async () => {
      let closing = 0
      let final = 0
      const url = await serve(runtime, (app) => app
        .use(Plugin.create({ name: 'final' }).on('onFinal', () => { final++ }))
        .controller(new Method({ path: '/' }).handler(({ response }) => response.stream(new ReadableStream({
          cancel() {
            closing++
            return new Promise(() => {})
          }
        })))))
      expect((await fetch(url, { method: 'HEAD' })).status).toBe(200)
      await Bun.sleep(10)
      expect([closing, final]).toEqual([1, 1])
    })

    test('limits invalid on an adapter used directly answer 500', async () => {
      const driver = (adapters[runtime] as AnyAdapter).clone({ limits: { maxBodyBytes: '10mb' as never }, logger: new QuietLogger() })
      const request = new AsterRequest({} as never, { getHeaders: () => ({}), getMethod: () => 'GET', getTarget: () => '/' } as never)
      expect(await driver.dispatch(request as never, (response) => response.getStatus())).toBe(500)
    })

    for (const value of [NaN, '10mb', -1]) {
      test(`request.limits with ${value} answers 500 instead of turning the limit off`, async () => {
        const url = await serve(runtime, (app) => app
          .use(Plugin.create({ name: 'limit' }).on('onRequest', ({ request }) => { request.limits = { ...request.limits, maxBodyBytes: value as number } }))
          .controller(new Method({ path: '/', methods: ['post'] }).handler(({ response }) => response.send('ok'))))
        const answer = await fetch(url, { method: 'POST', body: '123456789' })
        expect(answer.status).toBe(500)
        expect(await answer.text()).toContain('request.limits.maxBodyBytes must be a number of bytes')
      })
    }

    test('a path param accepts only the values of its enum', async () => {
      const url = await serve(runtime, (app) => app
        .controller(new Method({ path: '/posts/:status.enum[draft,live]' }).handler(({ response }) => response.send('ok')))
        .controller(new Method({ path: '/tags/[kind.enum[a,b]]/all' }).handler(({ url: parsed, response }) => response.send(parsed.getParams()))))
      expect((await fetch(`${url}/posts/live`)).status).toBe(200)
      expect((await fetch(`${url}/posts/other`)).status).toBe(400)
      expect(await (await fetch(`${url}/tags/a/all`)).json()).toEqual({ kind: ['a'] })
    })
  })
}

test('the values of an enum do not make another route', () => {
  expect(treePath('/a/:s.enum[x,y]/[t.enum[z]]?q.enum[k]')).toBe('/a/:s.enum/[t.enum]')
  expect(treePath('/lit.enum[a]/x')).toBe('/lit.enum[a]/x')
  const app = new AsterFlow({ logger: new QuietLogger() }).controller(new Method({ path: '/a/:s.enum[x]' }).handler(({ response }) => response.send('1')))
  expect(() => app.controller(new Method({ path: '/a/:s.enum[y]' }).handler(({ response }) => response.send('2')))).toThrow('Route already registered')
})

test('request.limits is checked per field and kept as a frozen copy', () => {
  const request = new AsterRequest({} as never, { getHeaders: () => ({}) } as never)
  for (const field of ['maxBodyBytes', 'drainCap', 'drainTimeoutMs', 'bodyTimeoutMs']) {
    expect(() => { request.limits = { [field]: 'x' } }).toThrow(`request.limits.${field} must be a number`)
  }
  expect(request.limits).toBeUndefined()
  const own = { maxBodyBytes: 5 }
  request.limits = own
  own.maxBodyBytes = NaN
  expect(request.limits).toEqual({ maxBodyBytes: 5 })
  expect(Object.isFrozen(request.limits)).toBe(true)
})

test('bun: a body above 128 MiB reaches an app whose limit allows it', async () => {
  const route = new Method({ path: '/', methods: ['post'] }).handler(({ request, response }) => response.send(String((request.getHeader('content-length')))))
  const size = 129 * 1024 * 1024
  const body = new Uint8Array(size)
  for (const [maxBodyBytes, status] of [[Infinity, 200], [size, 200], [size - 1, 413]] as const) {
    const url = await serve('bun', (app) => app.controller(route), { maxBodyBytes })
    const answer = await fetch(url, { method: 'POST', body, headers: { 'content-type': 'application/octet-stream' } })
    expect(answer.status).toBe(status)
    await answer.text()
  }
}, 30_000)

test('openapi documents an optional segment as two paths', () => {
  const { variants } = new RoutePath('/blog/[[page.enum[a,b]]]')
  expect(variants.map(({ key }) => key)).toEqual(['/blog', '/blog/{page}'])
  expect(variants[1]?.parameters[0]).toMatchObject({ name: 'page', schema: { enum: ['a', 'b'] } })
})
