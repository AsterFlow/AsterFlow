import { describe, expect, test } from 'bun:test'
import { z } from 'zod'
import type { Responders } from '@asterflow/response'
import { AsterFlow, type InferRoutesContext } from '../core/src/index'
import { Adapter, Runtime } from '../packages/adapter/src/index'
import { Request } from '../packages/request/src/index'
import { AsterResponse } from '../packages/response/src/controllers/Response'
import { Middleware, Method, inspect, extend, mount, Router, type AnyMiddleware, type AnyRouter, type MethodProps } from '../packages/router/src/index'

const auth = new Middleware<Responders, 'auth', { user: string }>({
  name: 'auth',
  onRun({ next }) {
    return next({ user: 'me' })
  }
})

type AnyGroup = Router<string, readonly AnyMiddleware[], Responders, readonly AnyRouter[]>
const routesOf = (group: AnyGroup) => inspect(group).routes as readonly Method<MethodProps>[]

describe('Middleware', () => {
  test('stores name and onRun', () => {
    expect(auth.name).toBe('auth')
    expect(typeof auth.onRun).toBe('function')
  })
})

describe('MethodClass', () => {
  test('constructor normalizes path, defaults to GET and stores middleware', () => {
    const route = new Method({ path: '/(protected)/users/:id', use: [auth] })

    expect(inspect(route).path).toBe('/users/:id')
    expect(inspect(route).methods.join(',')).toBe('get')
    expect(inspect(route).middlewares).toEqual([auth])
    expect(inspect(route).extensions).toEqual({})
  })

  test('constructor accepts a single verb and .handler() stores it', () => {
    const handler = ({ response }: { response: AsterResponse }) => response.success({ ok: true })
    const route = new Method({ path: '/post', type: ['post'] }).handler(handler)

    expect(inspect(route).methods.join(',')).toBe('post')
    expect(inspect(route).handler).toBe(handler)
  })

  test('constructor accepts an array of verbs', () => {
    const route = new Method({
      path: '/multi',
      type: ['get', 'put']
    }).handler(({ response }: { response: AsterResponse }) => response.success({ ok: true }))

    expect(inspect(route).methods.join(',')).toBe('get,put')
  })

  test('constructor accepts schema and handler together', () => {
    const schema = z.object({ name: z.string() })
    const handler = ({ response }: { response: AsterResponse }) => response.success({ ok: true })
    const route = new Method({ path: '/x', schema }).handler(handler)

    expect(inspect(route).schema).toBe(schema)
    expect(inspect(route).handler).toBe(handler)
  })

  test('middleware context is available in the handler', () => {
    const route = new Method({
      path: '/me',
      use: [auth]
    }).handler(({ user, response }: { user: string, response: AsterResponse }) => response.success({ user }))

    expect(inspect(route).middlewares).toEqual([auth])
  })

  test('extend keeps plugin data on the route', () => {
    const route = extend(new Method({ path: '/ext' }), { multipart: { field: {} } })

    expect(inspect(route).extensions.multipart).toEqual({ field: {} })
  })

  test('constructor rejects a non-function handler', () => {
    expect(() => {
      // @ts-expect-error - handler must be a function
      new Method({ path: '/bad' }).handler(1)
    }).toThrow(TypeError)
  })
})

describe('Router', () => {
  test('constructor normalizes prefix and applies middleware', () => {
    const router = new Router({ path: '/(protected)/api/', use: [auth] })

    expect(inspect(router).prefix).toBe('/api')
    expect(inspect(router).middlewares).toEqual([auth])
  })

  test('path composes prefix and mount() rebases children', () => {
    const router = new Router()
    const child = router.path('/users/')
    expect(inspect(child).path).toBe('/users')
    expect(inspect(router).routes).toEqual([child])

    mount(router, '/v2/')
    expect(inspect(router).prefix).toBe('/v2')
    expect(inspect(child).path).toBe('/v2/users')
  })

  test('mount() keeps an explicit prefix or path', () => {
    const router = new Router({ path: '/api' })
    mount(router, '/file')
    expect(inspect(router).prefix).toBe('/api')

    const declared = new Method({ path: '/declared' })
    mount(declared, '/file')
    expect(inspect(declared).path).toBe('/declared')

    const derived = new Method()
    mount(derived, '/file')
    expect(inspect(derived).path).toBe('/file')
  })

  test('controller() attaches standalone Methods and rebases them on mount()', () => {
    const list = new Method().handler(({ response }) => response.success({ ok: true }))
    const create = new Method().type(Method.POST).handler(({ response }) => response.created({ ok: true }))
    const sub = new Method({ path: '/location' }).type(Method.PATCH).handler(({ response }) => response.success({ ok: true }))

    const router = new Router({ use: [auth] }).controller(list, create, sub)
    mount(router, '/v1/records')

    const routes = routesOf(router)
    expect(routes).toHaveLength(3)
    expect(inspect(routes[0]!).path).toBe('/v1/records')
    expect(inspect(routes[0]!).methods).toEqual(['get'])
    expect(inspect(routes[0]!).middlewares).toEqual([auth])
    expect(inspect(routes[1]!).path).toBe('/v1/records')
    expect(inspect(routes[1]!).methods).toEqual(['post'])
    expect(inspect(routes[2]!).path).toBe('/v1/records/location')
    expect(inspect(routes[2]!).methods).toEqual(['patch'])

    // Original standalone Method instances stay immutable
    expect(inspect(list).path).toBe('')
    expect(inspect(list).middlewares).toEqual([])
  })

  test('the paths in the types are the registered ones', () => {
    const list = new Method().handler(({ response }) => response.noContent())
    const create = Method.type('post').handler(({ response }) => response.noContent())
    const item = new Method({ path: ':id/' }).handler(({ response }) => response.noContent())
    const deep = new Router({ path: '/deep' })
    const inner = new Router({ path: '/(admin)/in/' }).controller(list, item, deep.type('put').handler(({ response }) => response.noContent()))
    const app = new AsterFlow()
      .controller(new Router({ path: '/' }).controller(new Method({ path: 'root' }).handler(({ response }) => response.noContent())))
      .group({ basePath: '/v1', controllers: [new Router({ path: '/api' }).controller(inner, create), new Router({ path: '/' }).controller(item)] })
    type Path = keyof InferRoutesContext<typeof app.routes>
    // Exhaustive both ways: a missing or extra path does not compile, and the values are checked below.
    const typed: Record<Path, true> = { '/root': true, '/v1/api/in': true, '/v1/api/in/:id': true, '/v1/api/in/deep': true, '/v1/api': true, '/v1/:id': true }
    expect(app.routes.list().map(({ path }) => path).sort()).toEqual(Object.keys(typed).sort())
  })

  test('a base path without a slash and a path with only route groups are reachable', () => {
    const app = new AsterFlow()
      .group({ basePath: 'v1', controllers: [new Method({ path: 'q' }).handler(({ response }) => response.noContent())] })
      .controller(new Method({ path: '/(admin)' }).handler(({ response }) => response.noContent()))
    expect(app.routes.match('GET', '/v1/q')?.entry.path).toBe('/v1/q')
    expect(app.routes.match('GET', '/')?.entry.path).toBe('/')
  })

  test('constructor accepts controllers option and nested Routers', () => {
    const detail = new Method().handler(({ response }) => response.success({ ok: true }))
    const nested = new Router({ path: '/:id', controllers: [detail] })
    const root = new Router({ path: '/v1/records', controllers: [nested] })

    const routes = routesOf(root)
    expect(routes).toHaveLength(1)
    expect(inspect(routes[0]!).path).toBe('/v1/records/:id')
  })

  const ok = () => new AsterResponse()
  const paths = (router: AnyGroup) => routesOf(router).map((route) => inspect(route).path)

  test('controller() keeps the prefix and the middlewares of the group a route came from', () => {
    const outer = new Middleware({ name: 'outer', onRun: ({ next }) => next({}) })
    const inner = new Router({ path: '/in', use: [auth] })
    const route = inner.path('/b').handler(ok)
    const api = new Router({ path: '/api', use: [outer], controllers: [route] })

    expect(paths(api)).toEqual(['/api/in/b'])
    expect(inspect(routesOf(api)[0]!).middlewares).toEqual([outer, auth])
    expect(paths(new Router({ path: '/v2' }).controller(inner))).toEqual(['/v2/in/b'])
    expect(paths(inner)).toEqual(['/in/b'])
  })

  test('nested groups keep every prefix, and a late mount() re-bases all of them', () => {
    const leaf = new Router({ path: '/leaf' }).controller(new Method().handler(ok), new Method({ path: '/x' }).handler(ok))
    const middle = new Router().controller(leaf)
    const root = new Router().controller(middle)
    expect(paths(root)).toEqual(['/leaf', '/leaf/x'])

    mount(root, '/v1')
    expect(paths(root)).toEqual(['/v1/leaf', '/v1/leaf/x'])
    expect(paths(middle)).toEqual(['/leaf', '/leaf/x'])
  })

  test('an attached group refuses routes that no app would serve', () => {
    const inner = new Router({ path: '/in' })
    const unfinished = inner.path('/b')
    const api = new Router({ path: '/api' }).controller(inner)

    expect(() => inner.path('/late')).toThrow('The Router "/in" is already attached to another Router')
    expect(() => inner.type('get')).toThrow('already attached')
    expect(() => inner.controller(new Method().handler(ok))).toThrow('already attached')
    expect(() => unfinished.handler(ok)).toThrow('already attached')
    api.path('/open').handler(ok)
    expect(paths(api)).toEqual(['/api/in/b', '/api/open'])
  })

  test.each([
    ['an empty group', () => new Router({ controllers: [new Router({ path: '/in' })] }), /position 0 is a Router without routes/],
    ['undefined', () => new Router().controller(new Method(), undefined as never), /position 1 is undefined \(a circular import\?\)/],
    ['a plain object', () => new Router().controller({} as never), /position 0 is a plain object\. Expected a route/],
    ['the group itself', () => { const self = new Router(); self.path('/a').handler(ok); self.controller(self) }, /is the group itself/]
  ])('controller() refuses %s', (_name, build, message) => {
    expect(build).toThrow(TypeError)
    expect(build).toThrow(message)
  })

  test('an app serves the attached routes behind the guard of the group', async () => {
    const guard = new Middleware({ name: 'guard', onRun: ({ request, response, next }) => request.getHeader('x-key') ? next({}) : response.unauthorized({}) })
    const item = new Method({ path: '/:id' }).handler(({ response, url }) => response.success({ id: url.getParams().id }))
    const app = new AsterFlow({ driver: new Adapter({ runtime: Runtime.Node, listen: () => {} }) })
      .controller(new Router({ path: '/items', use: [guard] }).controller(item))
    await Reflect.apply(app.listen, app, [{}])
    const call = async (headers: Record<string, string>) => {
      const request = new (app.classes.get(Request))({} as never, { getBody: () => undefined, getHeaders: () => headers, getMethod: () => 'GET', getTarget: () => '/items/7' })
      const response = (await app.driver.dispatch(request as never, (sent) => sent) as AsterResponse).toResponse()
      return [response.status, await response.text()]
    }

    expect((await call({}))[0]).toBe(401)
    expect(await call({ 'x-key': '1' })).toEqual([200, '{"id":"7"}'])
  })
})
