import { describe, expect, spyOn, test } from 'bun:test'
import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { z } from 'zod'
import { z as z4 } from 'zod4'
import { Runtime, AsterFlow } from '../../../core/src/index'
import { AsterRequest } from '../../../packages/request/src/controllers/Request'
import { AsterResponse } from '../../../packages/response/src/controllers/Response'
import type { Responders } from '../../../packages/response/src/types/response'
import { Method, Middleware, Router } from '../../../packages/router/src/index'
import { Plugin } from '../../../packages/plugin/src/controllers/Plugin'
import { ErrorLog } from 'url-ast'

function makeApp() {
  const listenCalls: unknown[][] = []
  const app = new AsterFlow()
  Object.assign(app.adapter, { runtime: Runtime.Node, listen: async (...args: unknown[]) => { listenCalls.push(args) } })
  return { app, adapter: app.adapter, listen: listenCalls }
}

function makeRequest(path = '/hello', body: unknown = {}, method = 'GET'): AsterRequest {
  return new AsterRequest(new IncomingMessage(new Socket()), {
    getBody: async () => body,
    getHeaders: () => ({ 'content-type': 'application/json' }),
    getMethod: () => method,
    getTarget: () => path
  })
}

describe('app.is()', () => {
  test('matches only the runtime of the app', () => {
    const { app } = makeApp()
    expect(app.is(Runtime.Node)).toBe(true)
    expect(app.is(Runtime.Bun)).toBe(false)
  })
})

describe('AsterFlow controller and middleware registration', () => {
  test('controller registers a Method route', async () => {
    const { app, adapter } = makeApp()
    app.controller(new Method({ path: '/hello' }).handler(({ response }) => response.success({ ok: true })))

    const response = await adapter.onRequest!(makeRequest('/hello'), new AsterResponse())
    expect(response.getStatus()).toBe(200)
    expect(response.body).toEqual({ ok: true })
  })

  test('query template is parsed by url-ast but not indexed by the route tree', async () => {
    const { app, adapter } = makeApp()
    app.controller(new Method({ path: '/users/:id.number?fields.string' }).handler(({ response }) => response.success({ ok: true })))

    expect(app.routes.find('get', '/users/42')?.path).toBe('/users/:id.number?fields.string')

    const match = app.routes.match('GET', '/users/42?fields=name')
    expect(match?.params).toEqual({ id: 42 })
    expect(match?.url.getSearchParams()).toEqual({ fields: 'name' })

    const response = await adapter.onRequest!(makeRequest('/users/42?fields=name'), new AsterResponse())
    expect(response.getStatus()).toBe(200)
  })

  test('static route with a query template matches its pathname', async () => {
    const { app, adapter } = makeApp()
    app.controller(new Method({ path: '/s?page.number=1' }).handler(({ response }) => response.success({ ok: true })))

    expect(app.routes.find('get', '/s')).toBeDefined()
    const response = await adapter.onRequest!(makeRequest('/s?page=2'), new AsterResponse())
    expect(response.getStatus()).toBe(200)
  })

  test('controller expands Router children', async () => {
    const { app } = makeApp()
    const router = new Router({ path: '/api' })
    router.path('users')
    app.controller(router)

    expect(app.routes.find('get', '/api/users')).toBeDefined()
  })

  test('middleware composes a basePath and expands Routers', async () => {
    const { app, adapter } = makeApp()
    const method = new Method({ path: '/a' }).handler(({ response }) => response.success({ ok: true }))
    const nested = new Method({ path: '/nested/b' }).handler(({ response }: { response: AsterResponse }) => response.success({ ok: true }))
    app.group({ basePath: '/v1', controllers: [method, nested] })

    expect((await adapter.onRequest!(makeRequest('/v1/a'), new AsterResponse())).getStatus()).toBe(200)
    expect((await adapter.onRequest!(makeRequest('/v1/nested/b'), new AsterResponse())).getStatus()).toBe(200)
  })

  test('routes without a path are ignored and warned', async () => {
    const { app } = makeApp()
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    app.controller(new Method({ path: '' }).handler(({ response }: { response: AsterResponse }) => response.success({ ok: true })))
    expect(warn).toHaveBeenCalled()
  })
})

describe('AsterFlow request handling', () => {
  test('returns 404 for an unknown route', async () => {
    const { adapter } = makeApp()
    const response = await adapter.onRequest!(makeRequest('/missing'), new AsterResponse())
    expect(response.getStatus()).toBe(404)
    expect(response.body).toEqual(expect.objectContaining({ code: 'ROUTE_NOT_FOUND' }))
  })

  test('parses dynamic params before running the handler', async () => {
    const { app, adapter } = makeApp()
    app.controller(new Method({ path: '/users/:id' }).handler(({ url, response }) =>
      response.success({ id: url.getParams().id })
    ))

    const response = await adapter.onRequest!(makeRequest('/users/42'), new AsterResponse())
    expect(response.body).toEqual({ id: '42' })
  })

  test('runs middleware and merges its context into the handler args', async () => {
    const { app, adapter } = makeApp()
    const auth = new Middleware<Responders, 'auth', { user: string }>({
      name: 'auth',
      onRun({ next }) {
        return next({ user: 'me' })
      }
    })
    app.controller(new Method({
      path: '/me',
      use: [auth]
    }).handler(({ user, response }: { user: string, response: AsterResponse }) => response.success({ user })))

    const response = await adapter.onRequest!(makeRequest('/me'), new AsterResponse())
    expect(response.body).toEqual({ user: 'me' })
  })

  test('short-circuits when middleware returns a response', async () => {
    const { app, adapter } = makeApp()
    const auth = new Middleware<Responders, 'auth', Record<string, never>>({
      name: 'auth',
      onRun({ response }) {
        return response.unauthorized({ error: 'UNAUTHORIZED' })
      }
    })
    app.controller(new Method({
      path: '/deny',
      use: [auth]
    }).handler(({ response }: { response: AsterResponse }) => response.success({ ok: true })))

    const response = await adapter.onRequest!(makeRequest('/deny'), new AsterResponse())
    expect(response.getStatus()).toBe(401)
  })

  test('validates schema and sends the parsed data', async () => {
    const { app, adapter } = makeApp()
    const schema = z.object({ name: z.string() })
    app.controller(new Method({
      path: '/schema',
      schema
    }).handler(({ schema: body, response }: { schema: { name: string }, response: AsterResponse }) => response.success(body)))

    const ok = await adapter.onRequest!(makeRequest('/schema', { name: 'Aster' }), new AsterResponse())
    expect(ok.getStatus()).toBe(200)

    const bad = await adapter.onRequest!(makeRequest('/schema', {}), new AsterResponse())
    expect(bad.getStatus()).toBe(422)
  })

  test('maps thrown ErrorLog to 400 and other errors to 500', async () => {
    const { app, adapter } = makeApp()
    app.controller(new Method({ path: '/bad' }).handler(() => {
      throw new ErrorLog('AST', 'bad ast', 0, 1)
    }))
    app.controller(new Method({ path: '/boom' }).handler(() => {
      throw new Error('boom')
    }))

    expect((await adapter.onRequest!(makeRequest('/bad'), new AsterResponse())).getStatus()).toBe(400)
    expect((await adapter.onRequest!(makeRequest('/boom'), new AsterResponse())).getStatus()).toBe(500)
  })
})

describe('AsterFlow body precedence', () => {
  test('a body published by a plugin wins over request.getBody()', async () => {
    const { app, adapter } = makeApp()
    app.controller(new Method({ path: '/echo' }).handler(({ schema, response }) => response.success({ body: schema })))
    const request = makeRequest('/echo', { from: 'adapter' }).extend({ body: { from: 'plugin' } })

    const response = await adapter.onRequest!(request, new AsterResponse())
    expect(response.body).toEqual({ body: { from: 'plugin' } })
  })

  test('hooks receive the plugin context', async () => {
    const { app, adapter } = makeApp()
    let seen: unknown
    app.use(Plugin.create({ name: 'ctx' }).config({ flag: true }).on('onRequest', ({ context }) => {
      seen = context.flag
    }))

    await adapter.onRequest!(makeRequest('/missing'), new AsterResponse())
    expect(seen).toBe(true)
  })
})

describe('AsterFlow schema output', () => {
  test('the handler receives the zod-parsed value (transforms applied)', async () => {
    const { app, adapter } = makeApp()
    app.controller(new Method({ path: '/zod', type: ['post'], schema: z.object({ email: z.string().trim().toLowerCase() }) })
      .handler(({ schema, response }) => response.success({ email: schema.email })))

    const response = await adapter.onRequest!(makeRequest('/zod', { email: '  A@B.COM ' }, 'POST'), new AsterResponse())
    expect(response.body).toEqual({ email: 'a@b.com' })
  })

  test('the handler receives the parsed value of a zod 4 schema', async () => {
    const { app, adapter } = makeApp()
    app.controller(new Method({ path: '/z4', type: ['post'], schema: z4.object({ name: z4.string() }) })
      .handler(({ schema, response }) => response.success({ name: schema.name })))

    const ok = await adapter.onRequest!(makeRequest('/z4', { name: 'Aster' }, 'POST'), new AsterResponse())
    expect(ok.body).toEqual({ name: 'Aster' })
    const failed = await adapter.onRequest!(makeRequest('/z4', {}, 'POST'), new AsterResponse())
    expect(failed.getStatus()).toBe(422)
    expect(failed.body).toMatchObject({ code: 'VALIDATION_FAILED', details: { issues: [{ path: ['name'] }] } })
  })

  test('response hooks of a matched route receive the plugin context', async () => {
    const { app, adapter } = makeApp()
    let seen: unknown
    app.use(Plugin.create({ name: 'ctx' }).config({ flag: 'on' }).on('onResponse', ({ context, router }) => {
      seen = [context.flag, router?.path]
    }))
    app.controller(new Method({ path: '/hit' }).handler(({ response }) => response.success({ ok: true })))

    await adapter.onRequest!(makeRequest('/hit'), new AsterResponse())
    expect(seen).toEqual(['on', '/hit'])
  })
})

describe('AsterFlow plugins and listen', () => {
  test('use registers extension and hooks', async () => {
    const { app, adapter } = makeApp()
    const plugin = Plugin.create({ name: 'security' })
      .decorate('version', '1')
      .extends(() => ({ hello: () => 'world' }))
      .on('onRequest', ({ response }) => response.unauthorized({ error: 'UNAUTHORIZED' }))

    app.use(plugin)

    const response = await adapter.onRequest!(makeRequest('/'), new AsterResponse())
    expect(response.getStatus()).toBe(401)
  })

  test('listen runs resolvers and lifecycle hooks', async () => {
    const { app, listen } = makeApp()
    let resolved = false
    const plugin = Plugin.create({ name: 'config' })
      .config({ value: 1 })
      .derive('double', (context) => {
        resolved = true
        return context.value * 2
      })
      .on('beforeInitialize', () => {})
      .on('afterInitialize', () => {})

    app.use(plugin)
    await app.listen({ port: 0 })

    expect(resolved).toBe(true)
    expect(listen).toHaveLength(1)
  })
})

describe('AsterFlow route introspection', () => {
  test('routes.list() lists every registered Method with its final path, in order', () => {
    const { app } = makeApp()
    const a = new Method({ path: '/a' }).handler(({ response }) => response.success({ ok: true }))
    const b = new Method({ path: '/b', type: ['post', 'put'] }).handler(({ response }) => response.success({ ok: true }))
    app.group({ basePath: '/v1', controllers: [a, b] })

    expect(app.routes.list().map(({ path, methods, route }) => ({ path, methods, route: route as unknown }))).toEqual([
      { path: '/v1/a', methods: ['get'], route: a },
      { path: '/v1/b', methods: ['post', 'put'], route: b }
    ])
    expect(app.routes.find('put', '/v1/b')).toBe(app.routes.list()[1])
  })
})

describe('runtime', () => {
  test('the app runs on the runtime of the process and exposes its server while listening', async () => {
    const app = new AsterFlow()
    expect(app.runtime).toBe(Runtime.Bun)
    expect(app.server).toBeUndefined()
    await app.listen({ port: 0, hostname: '127.0.0.1' })
    expect(app.server).toBe(app.adapter.server)
    expect((app.server as Bun.Server<unknown>).port).toBeGreaterThan(0)
    await app.close()
    expect(app.server).toBeUndefined()
  })
})
