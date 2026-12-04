/* eslint-disable @typescript-eslint/no-unused-vars -- values/aliases exist only for tstyche */

import { AsterFlow, type BuildRouteContext, type InferPath, type InferRoutesContext, type RouteResponse } from 'asterflow'
import { Method, Router, Middleware, RouteInspector, type PropsOf } from '@asterflow/router'
import type { AsterResponse, Responders } from '@asterflow/response'
import { z } from 'zod'
import { describe, expect, test } from 'tstyche'

type ContextOf<App> = App extends { routes: infer Table } ? InferRoutesContext<Table> : never

describe('Method', () => {
  test('single verb is preserved', () => {
    const route = new Method({
      path: '/x',
      methods: ['get']
    }).handler(({ response }) => response.success({ ok: true }))

    expect(RouteInspector.inspect(route).methods).type.toBe<readonly ['get']>()
    expect(RouteInspector.inspect(route).path).type.toBe<'/x'>()
  })

  test('put and explicit path are preserved', () => {
    const route = new Method({
      path: '/put',
      methods: ['put']
    }).handler(({ response }) => response.success({ ok: true }))

    expect(RouteInspector.inspect(route).path).type.toBe<'/put'>()
    expect(RouteInspector.inspect(route).methods).type.toBe<readonly ['put']>()
  })

  test('array of verbs is preserved', () => {
    const route = new Method({
      path: '/multi',
      methods: ['get', 'post']
    }).handler(({ response }) => response.success({ ok: true }))

    expect(RouteInspector.inspect(route).methods).type.toBe<readonly ['get', 'post']>()
  })

  test('default verb is get', () => {
    const route = new Method({
      path: '/default'
    }).handler(({ response }) => response.success({ ok: true }))

    expect(RouteInspector.inspect(route).methods).type.toBe<readonly ['get']>()
  })

  test('invalid verb is rejected', () => {
    // @ts-expect-error - 'trace' is not a supported HTTP method
    new Method({ methods: ['trace'] })
  })

  test('handler must return a response', () => {
    // @ts-expect-error - a plain object is not an AsterResponse
    new Method({ }).handler(() => ({ ok: true }))
  })
})

describe('Router', () => {
  test('prefix and subpath are preserved', () => {
    const route = new Router({ path: '/api' }).path('users/:id')

    expect(RouteInspector.inspect(route).path).type.toBe<'/api/users/:id'>()
  })

  test('route groups and trailing slashes are normalized', () => {
    const router = new Router({ path: '/(protected)/api/' })

    expect(RouteInspector.inspect(router).prefix).type.toBe<'/api'>()
    expect<PropsOf<ReturnType<typeof router.path<'users/'>>>['path']>().type.toBe<'/api/users'>()
    expect<PropsOf<ReturnType<typeof router.path<'/admin/'>>>['path']>().type.toBe<'/api/admin'>()
  })

  test('empty prefix is preserved for fs-derived groups', () => {
    const router = new Router({ path: '' })

    expect(RouteInspector.inspect(router).prefix).type.toBe<''>()
    expect<PropsOf<ReturnType<typeof router.path<'users'>>>['path']>().type.toBe<'/users'>()
    expect<PropsOf<ReturnType<typeof router.path<''>>>['path']>().type.toBe<'/'>()
  })
})

describe('AsterFlow', () => {
  test('direct controller preserves path and methods', () => {
    const route = new Method({
      path: '/api/users/:id',
      methods: ['get']
    }).handler(({ response }) => response.success({ ok: true }))
    const app = new AsterFlow().controller(route)
    type Context = ContextOf<typeof app>
    type Entry = Context['/api/users/:id']

    expect<Entry['path']>().type.toBe<'/api/users/:id'>()
    expect<Entry['methods']>().type.toBe<readonly ['get']>()
    expect<Entry['url']['input']>().type.toBe<'/api/users/:id'>()
    expect<PropsOf<Entry['route']>>().type.toBe<PropsOf<typeof route>>()
  })

  test('middleware composes basePath and keeps methods', () => {
    const getRoute = new Method({
      path: '/a'
    }).handler(({ response }) => response.success({ ok: true }))
    const putRoute = new Method({
      path: '/b',
      methods: ['put']
    }).handler(({ response }) => response.success({ ok: true }))
    const app = new AsterFlow().group({ basePath: '/v1', controllers: [getRoute, putRoute] })
    type Context = ContextOf<typeof app>

    expect<Context['/v1/a']['path']>().type.toBe<'/v1/a'>()
    expect<Context['/v1/a']['methods']>().type.toBe<readonly ['get']>()
    expect<Context['/v1/b']['path']>().type.toBe<'/v1/b'>()
    expect<Context['/v1/b']['methods']>().type.toBe<readonly ['put']>()
  })

  test('route context preserves handler return type', () => {
    const route = new Method({
      path: '/api/users/:id',
      methods: ['get']
    }).handler(({ response }) => response.success({ ok: true }))
    const app = new AsterFlow().controller(route)
    type Context = ContextOf<typeof app>
    type Entry = Context['/api/users/:id']
    type Handler = PropsOf<Entry['route']>['handler']
    type Result = Awaited<ReturnType<Handler>>

    expect<Result>().type.toBeAssignableTo<AsterResponse>()
    expect<RouteResponse<Entry['route']>>().type.toBe<Result>()
  })

  test('BuildRouteContext keeps methods', () => {
    const route = new Method({
      path: '/multi',
      methods: ['get', 'put']
    }).handler(({ response }) => response.success({ ok: true }))
    type Entry = BuildRouteContext<typeof route>['/multi']

    expect<Entry['path']>().type.toBe<'/multi'>()
    expect<Entry['methods']>().type.toBe<readonly ['get', 'put']>()
  })

  test('mutated Router group keeps its prefix and a broad RouteEntry', () => {
    const group = new Router({ path: '/group' })
    group.path('users/:id')
    const app = new AsterFlow().controller(group)
    type Entry = ContextOf<typeof app>['/group/users/:id']

    expect<keyof ContextOf<typeof app>>().type.toBe<`/group${string}`>()
    expect<Entry['path']>().type.toBe<`/group${string}`>()
    expect<Entry['methods']>().type.toBe<readonly ('all' | 'get' | 'post' | 'put' | 'delete' | 'options' | 'head' | 'patch')[]>()
  })
})

describe('Handler typing', () => {
  test('middleware context is spread into handler args', () => {
    const auth = new Middleware<Responders, 'auth', { user: { id: number } }>({
      name: 'auth',
      onRun({ next }) {
        return next({ user: { id: 1 } })
      }
    })
    const route = new Method({
      path: '/me',
      use: [auth]
    }).handler(({ user, response }) => response.success({ id: user.id }))
    type Arg = Parameters<PropsOf<typeof route>['handler']>[0]

    expect<Arg['user']>().type.toBe<{ id: number }>()
  })

  test('schema is inferred in handler args', () => {
    const route = new Method({
      path: '/schema',
      methods: ['post'],
      schema: z.object({ name: z.string() })
    }).handler(({ schema, response }) => response.success({ name: schema.name }))
    type Arg = Parameters<PropsOf<typeof route>['handler']>[0]

    expect<Arg['schema']>().type.toBe<{ name: string }>()
  })

  test('url params are inferred in handler args', () => {
    const route = new Method({
      path: '/api/users/:id'
    }).handler(({ url, response }) => response.success({ id: url.getParams().id }))
    type Arg = Parameters<PropsOf<typeof route>['handler']>[0]
    type Params = ReturnType<Arg['url']['getParams']>

    expect<Params>().type.toBe<{ id: string }>()
  })

  test('async handler response is unwrapped', () => {
    const route = new Method({
      path: '/async'
    }).handler(async ({ response }) => response.created({ id: 1 }))
    type Status = RouteResponse<typeof route> extends { getStatus(): infer S } ? S : never

    expect<Status>().type.toBe<201>()
  })
})

describe('Path normalization', () => {
  test('Method strips route groups', () => {
    const route = new Method({
      path: '/(protected)/api'
    }).handler(({ response }) => response.success({ ok: true }))

    expect(RouteInspector.inspect(route).path).type.toBe<'/api'>()
  })

  test('InferPath strips route groups', () => {
    const router = new Router({ path: '/(protected)/api' })

    expect<InferPath<typeof router>>().type.toBe<'/api'>()
  })

  test('AsterFlow context normalizes a protected Method path', () => {
    const route = new Method({
      path: '/(protected)/api'
    }).handler(({ response }) => response.success({ ok: true }))
    const app = new AsterFlow().controller(route)
    type Context = ContextOf<typeof app>

    expect<Context['/api']['path']>().type.toBe<'/api'>()
  })
})

describe('extend', () => {
  test('extend without a type argument keeps the request intact', () => {
    RouteInspector.extend(new Method({ path: '/ext' }), { flag: true }).handler(({ request, response }) => {
      expect(request.getBody).type.not.toBe<unknown>()
      return response.success({ ok: true })
    })
  })
})

