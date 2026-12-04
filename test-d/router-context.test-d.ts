/* eslint-disable @typescript-eslint/no-unused-vars -- values used only by tstyche */

import { AsterFlow, type InferRoutesContext, type RouteResponses } from 'asterflow'
import { Method, Middleware, RouteInspector, Router, type AnyMiddleware, type AnyRouter, type MethodKeys, type PropsOf, type RouterOptions } from '@asterflow/router'
import { describe, expect, test } from 'tstyche'

const auth = new Middleware({
  name: 'auth',
  onRun: ({ request, response, next }) => request.getHeader('x-user') ? next({ userId: 7 }) : response.unauthorized({ error: 'no' })
})
const audit = new Middleware({ name: 'audit', onRun: ({ next }) => next({ trace: 'a' }) })
const list = new Method().handler(({ response }) => response.success([{ id: 1 }]))
const create = new Method().type('post').handler(({ response }) => response.created({ id: 2 }))
const item = new Method({ path: '/:id' }).use(audit).handler(({ response }) => response.success({ id: 3 }))

describe('routes of a Router in the app', () => {
  test('keep path, verb, middlewares and responses', () => {
    const app = new AsterFlow().controller(new Router({ path: '/users', use: [auth], controllers: [item] }))
    type Context = InferRoutesContext<typeof app.routes>
    type Entry = Context['/users/:id']

    expect<keyof Context>().type.toBe<'/users/:id'>()
    expect<Entry['path']>().type.toBe<'/users/:id'>()
    expect<Entry['methods']>().type.toBe<readonly ['get']>()
    expect<Entry['definition']['path']>().type.toBe<'/users/:id'>()
    expect<PropsOf<Entry['route']>['middlewares']>().type.toBe<[typeof auth, typeof audit]>()
    expect<RouteResponses<Entry['route']>>().type.toBe<{ status: 200, body: { id: number } } | { status: 401, body: { error: string } }>()
  })

  test('verbs that share a path are a union, in a group and in a chain', () => {
    const grouped = new AsterFlow().controller(new Router({ path: '/users' }).controller(list, create))
    const chained = new AsterFlow()
      .controller(new Method({ path: '/users' }).handler(({ response }) => response.success([{ id: 1 }])))
      .controller(new Method({ path: '/users' }).type('post').handler(({ response }) => response.created({ id: 2 })))
    type Grouped = InferRoutesContext<typeof grouped.routes>['/users']
    type Chained = InferRoutesContext<typeof chained.routes>['/users']

    expect<Grouped['methods']>().type.toBe<readonly ['get'] | readonly ['post']>()
    expect<Chained['methods']>().type.toBe<readonly ['get'] | readonly ['post']>()
    expect<RouteResponses<Extract<Grouped, { methods: readonly ['post'] }>['route']>>().type.toBe<{ status: 201, body: { id: number } }>()
    expect<RouteResponses<Extract<Chained, { methods: readonly ['post'] }>['route']>>().type.toBe<{ status: 201, body: { id: number } }>()
  })

  test('nested groups join prefixes and middlewares, also under app.group()', () => {
    const inner = new Router({ path: '/(admin)/in/', use: [audit] }).controller(list, item)
    const app = new AsterFlow().group({ basePath: '/v1', controllers: [new Router({ path: '/api', use: [auth] }).controller(inner), create, item] })
    type Context = InferRoutesContext<typeof app.routes>

    expect<Context>().type.toHaveProperty('/v1/api/in')
    expect<Context>().type.toHaveProperty('/v1/api/in/:id')
    expect<Context>().type.toHaveProperty('/v1/:id')
    expect<PropsOf<Context['/v1/api/in/:id']['route']>['middlewares']>().type.toBe<[typeof auth, typeof audit, typeof audit]>()
  })

  test('a route of group.type() answers at the prefix of its group', () => {
    const inner = new Router({ path: '/in' })
    const app = new AsterFlow().controller(new Router({ path: '/out' }).controller(inner.type('put').handler(({ response }) => response.noContent())))

    expect<keyof InferRoutesContext<typeof app.routes>>().type.toBe<'/out/in'>()
  })

  test('a path that is not a literal is not mistaken for a missing one', () => {
    const path: string = '/x'
    const app = new AsterFlow().controller(new Router({ path: '/users' }).controller(new Method({ path }).handler(({ response }) => response.noContent())))

    expect<keyof InferRoutesContext<typeof app.routes>>().type.toBe<`/users${string}`>()
  })

  test('a Router without a path may take its prefix from a file', () => {
    const app = new AsterFlow()
      .group({ basePath: '/v1', controllers: [new Router().controller(item)] })
      .controller(new Router({ path: '/' }).controller(item))
    type Context = InferRoutesContext<typeof app.routes>

    expect<keyof Context>().type.toBe<'/:id' | `/v1${string}/:id`>()
    expect<Context['/v1/:id']['methods']>().type.toBe<readonly ['get']>()
    expect<Context['/v1/users/:id']['methods']>().type.toBe<readonly ['get']>()
  })

  test('open paths that overlap keep every verb', () => {
    const put = new Method({ path: '/users/:id', methods: ['put'] }).handler(({ response }) => response.noContent())
    const app = new AsterFlow().controller(new Router().controller(item, put))

    expect<InferRoutesContext<typeof app.routes>['/users/:id']['methods']>().type.toBe<readonly ['get'] | readonly ['put']>()
  })

  test('open paths that cannot overlap stay apart', () => {
    const put = new Method({ path: '/:id', methods: ['put'] }).handler(({ response }) => response.noContent())
    const users = new Router({ path: '/users' })
    users.path('/me').handler(({ response }) => response.noContent())
    const app = new AsterFlow()
      .group({ basePath: '/v1', controllers: [new Router().controller(item)] })
      .group({ basePath: '/v2', controllers: [new Router().controller(put)] })
      .controller(users)
    type Context = InferRoutesContext<typeof app.routes>

    expect<Context['/v1/:id']['methods']>().type.toBe<readonly ['get']>()
    expect<Context['/v2/:id']['methods']>().type.toBe<readonly ['put']>()
    expect<Context['/users/me']['methods']>().type.toBe<readonly MethodKeys[]>()
  })

  test('a path with only a route group or only a query answers at the group', () => {
    const grouped = new Method({ path: '(admin)' }).handler(({ response }) => response.noContent())
    const query = new Method({ path: '?page', methods: ['put'] }).handler(({ response }) => response.noContent())
    const app = new AsterFlow().controller(new Router({ path: '/a' }).controller(grouped, query))

    expect<keyof InferRoutesContext<typeof app.routes>>().type.toBe<'/a'>()
  })

  test('the definition keeps param types and query', () => {
    const route = new Method({ path: '/:id.number?page.number' }).handler(({ response }) => response.noContent())
    const app = new AsterFlow().controller(new Router({ path: '/a' }).controller(new Router({ path: '/b' }).controller(route)))

    expect<InferRoutesContext<typeof app.routes>['/a/b/:id']['definition']['path']>().type.toBe<'/a/b/:id.number?page.number'>()
  })

  test('a list of unknown routes does not hide the known ones', () => {
    const rest: AnyRouter[] = []
    const app = new AsterFlow().controller(new Router({ path: '/v' }).controller(item, ...rest))

    expect<InferRoutesContext<typeof app.routes>['/v/:id']['methods']>().type.toBe<readonly ['get']>()
    expect<InferRoutesContext<typeof app.routes>['/v/other']['methods']>().type.toBe<readonly MethodKeys[]>()
  })

  test('20 nested groups compile', () => {
    const g1 = new Router({ path: '/n', use: [audit] }).controller(item)
    const g2 = new Router({ path: '/n', use: [audit] }).controller(g1)
    const g3 = new Router({ path: '/n', use: [audit] }).controller(g2)
    const g4 = new Router({ path: '/n', use: [audit] }).controller(g3)
    const g5 = new Router({ path: '/n', use: [audit] }).controller(g4)
    const g6 = new Router({ path: '/n', use: [audit] }).controller(g5)
    const g7 = new Router({ path: '/n', use: [audit] }).controller(g6)
    const g8 = new Router({ path: '/n', use: [audit] }).controller(g7)
    const g9 = new Router({ path: '/n', use: [audit] }).controller(g8)
    const g10 = new Router({ path: '/n', use: [audit] }).controller(g9)
    const g11 = new Router({ path: '/n', use: [audit] }).controller(g10)
    const g12 = new Router({ path: '/n', use: [audit] }).controller(g11)
    const g13 = new Router({ path: '/n', use: [audit] }).controller(g12)
    const g14 = new Router({ path: '/n', use: [audit] }).controller(g13)
    const g15 = new Router({ path: '/n', use: [audit] }).controller(g14)
    const g16 = new Router({ path: '/n', use: [audit] }).controller(g15)
    const g17 = new Router({ path: '/n', use: [audit] }).controller(g16)
    const g18 = new Router({ path: '/n', use: [audit] }).controller(g17)
    const g19 = new Router({ path: '/n', use: [audit] }).controller(g18)
    const g20 = new Router({ path: '/n', use: [audit] }).controller(g19)
    const app = new AsterFlow().controller(g20)

    expect<keyof InferRoutesContext<typeof app.routes>>().type.toBe<'/n/n/n/n/n/n/n/n/n/n/n/n/n/n/n/n/n/n/n/n/:id'>()
  })

  test('options, explicit generics, subclasses and generic helpers accept a list or one middleware', () => {
    const options: RouterOptions = { path: '/x', use: auth }
    const exact: RouterOptions<'/x', [typeof auth]> = { use: auth }
    expect(new Router<'/u', [typeof auth]>({ use: auth })).type.toBe<Router<'/u', [typeof auth]>>()
    class Users extends Router<'/users', [typeof auth]> {
      constructor() { super({ path: '/users', use: [auth] }) }
    }
    const make = <const P extends string, const M extends readonly AnyMiddleware[]>(path: P, use: M): Router<P, M> => new Router({ path, use })
    new Users().path('/me').handler(({ userId, response }) => response.success({ userId }))
    expect(make('/m', [auth])).type.toBe<Router<'/m', readonly [typeof auth]>>()
    const value: unknown = new Users()
    if (value instanceof Router) expect(RouteInspector.inspect(value).middlewares).type.not.toBe<[]>()
  })

  test('routes started with group.path() are typed when they are registered themselves', () => {
    const users = new Router({ path: '/users', use: [auth] })
    const me = users.path('/me').handler(({ userId, response }) => response.success({ userId }))
    const stats = users.path('/stats').type('post').handler(({ response }) => response.noContent())
    const app = new AsterFlow().group({ basePath: '/', controllers: [me, stats] })
    type Context = InferRoutesContext<typeof app.routes>

    expect<keyof Context>().type.toBe<'/users/me' | '/users/stats'>()
    expect<RouteResponses<Context['/users/me']['route']>>().type.toBe<{ status: 200, body: { userId: number } } | { status: 401, body: { error: string } }>()
  })

  test('a single middleware in `use` keeps its values', () => {
    new Router({ path: '/users', use: auth }).path('/me').handler(({ userId, response }) => {
      expect(userId).type.toBe<number>()
      return response.noContent()
    })
  })
})
