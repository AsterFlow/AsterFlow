import { describe, expect, test } from 'bun:test'
import { AsterFlow, Logger } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import { Plugin } from '../packages/plugin/src/index'
import { createBunRequest } from '../packages/request/src/index'
import { Method, RouteInspector } from '../packages/router/src/index'

/** Keeps every warning with its details. */
class Recorder extends Logger {
  readonly warnings: [message: string, details: unknown][] = []
  protected override write(level: string, message: string, details?: Record<string, unknown>): void {
    if (level === 'warn') this.warnings.push([message, details])
  }
}

const route = (path: string, methods: ('get' | 'post' | 'all')[] = ['get']) => new Method({ path, methods }).handler(({ response }) => response.send(path))

describe('registering a route', () => {
  test('the same method and path twice is refused, and routes.list() keeps the first one only', () => {
    const app = new AsterFlow().controller(route('/x', ['get', 'post']))
    expect(() => app.controller(route('/x/'))).toThrow('Route already registered: GET /x')
    expect(() => app.controller(route('/x?page.number', ['post']))).toThrow('Route already registered: POST /x')
    expect(app.routes.list()).toHaveLength(1)
  })

  test('the same dynamic path twice is refused', () => {
    const app = new AsterFlow().controller(route('/users/:id'))
    expect(() => app.controller(route('/users/:id'))).toThrow('Route already registered: GET /users/:id')
  })

  test('a static path under a dynamic one, another method and "all" are different routes', () => {
    const app = new AsterFlow().controller(route('/users/:id')).controller(route('/users/me')).controller(route('/users/me', ['post'])).controller(route('/users/me', ['all']))
    expect(app.routes.list()).toHaveLength(4)
    expect(app.routes.find('get', '/users/me')?.path).toBe('/users/me')
  })

  test('a route without a path is reported with how to declare it', () => {
    const logger = new Recorder()
    new AsterFlow({ logger }).controller(Method.type('get').handler(({ response }) => response.send('x')))
    expect(logger.warnings).toEqual([['Route not registered (no path declared)', expect.objectContaining({ Solution: expect.stringContaining('new Method({ path: \'/users\' })') })]])
  })
})

describe('a route that nobody answers', () => {
  test('without a handler, listen() refuses to start', async () => {
    const app = new AsterFlow().controller(new Method({ path: '/x', methods: ['get', 'post'] }))
    await expect(app.listen({ port: 0 })).rejects.toThrow('Route GET|POST /x has no handler: finish it with .handler(fn)')
    expect(app.driver.server).toBeUndefined()
  })

  test('answered by a plugin, it needs that plugin registered', async () => {
    const served = () => RouteInspector.extend(new Method({ path: '/live' }), { servedBy: 'live' })
    await expect(new AsterFlow().controller(served()).listen({ port: 0 })).rejects.toThrow('Route GET /live uses the plugin "live", which is not registered')
    const app = new AsterFlow().controller(served()).use(Plugin.create({ name: 'live' }))
    await app.listen({ port: 0 })
    await app.close({ force: true })
  })
})

describe('a query declared in the path', () => {
  const respond = async (path: string, target: string) => {
    const app = new AsterFlow({ driver: adapters.bun, logger: new Recorder() })
      .controller(new Method({ path: path as '/s?page.number=1&~q' }).handler(({ url, response }) => response.send({ ...url.getSearchParams() })))
    const res = await app.driver.dispatch(createBunRequest(new Request(`http://t${target}`)), (response) => response.toResponse())
    return { status: res!.status, body: await res!.json() }
  }

  for (const [path, base] of [['/s?page.number=1&~q', '/s'], ['/t/:id?page.number=1&~q', '/t/1']] as const) {
    test(`${path}: defaults apply, values are converted and an invalid one is a 400`, async () => {
      expect(await respond(path, `${base}?q=a`)).toEqual({ status: 200, body: { q: 'a', page: 1 } })
      expect(await respond(path, `${base}?page=3`)).toMatchObject({ status: 200, body: { page: 3 } })
      expect(await respond(path, `${base}?page=x`)).toMatchObject({ status: 400, body: { code: 'AST_ERROR', details: { code: 'E_CAST_NUMBER' } } })
    })
  }
})

describe('registering a plugin', () => {
  test('the same plugin twice, without another config, warns', () => {
    const logger = new Recorder()
    const plugin = Plugin.create({ name: 'twice' })
    new AsterFlow({ logger }).use(plugin)
    expect(logger.warnings).toEqual([])
    const other = new Recorder()
    new AsterFlow({ logger: other }).use(plugin).use(plugin)
    const configured = new Recorder()
    const prefixed = Plugin.create({ name: 'prefixed' }).requires<{ prefix: string }>()
    new AsterFlow({ logger: configured }).use(prefixed, { prefix: '/a' }).use(prefixed, { prefix: '/b' })
    expect(configured.warnings).toEqual([])
    expect(other.warnings).toEqual([[expect.stringContaining('registered more than once'), expect.objectContaining({ Plugin: 'twice' })]])
  })
})

describe('the 2.x inline API', () => {
  test('app.method() and app.router() throw the replacement', () => {
    const app = new AsterFlow()
    // @ts-expect-error - removed in 3.0: the call does not compile either
    expect(() => app.method('post', { path: '/users' })).toThrow('app.controller(new Method({ path: \'/users\' }).type(\'post\')')
    // @ts-expect-error - removed in 3.0: the call does not compile either
    expect(() => app.router({ path: '/users' })).toThrow('app.middleware({ basePath: \'/users\'')
  })
})
