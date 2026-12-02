import type { Responders } from '@asterflow/response'
import {
  Method,
  Router,
  type AnyRouter,
  type JoinRouterPath,
  type MethodKeys,
  type NormalizeRoutePath,
  type NormalizeRouterPrefix,
  type RouterOptions,
  type StripRouteGroups,
  RouteInspector
} from '@asterflow/router'
import { describe, expect, test } from 'tstyche'

describe('Router type helpers', () => {
  test('path composition and normalization', () => {
    expect<JoinRouterPath<'/api', 'users/:id'>>().type.toBe<'/api/users/:id'>()
    expect<JoinRouterPath<'/(protected)/api/', '/users/'>>().type.toBe<'/api/users'>()
    expect<StripRouteGroups<'/(protected)/users'>>().type.toBe<'/users'>()
    expect<NormalizeRouterPrefix<'/(protected)/api/'>>().type.toBe<'/api'>()
    expect<NormalizeRouterPrefix<''>>().type.toBe<''>()
    expect<NormalizeRoutePath<'/(protected)/api/'>>().type.toBe<'api'>()
  })

  test('RouterOptions accepts path and middleware', () => {
    const options: RouterOptions<'/api'> = { path: '/api', use: [] }
    const router = new Router(options)

    expect(options.path).type.toBe<'/api' | undefined>()
    expect(RouteInspector.inspect(router).prefix).type.toBe<'/api'>()
  })

  test('finished Method and Router satisfy AnyRouter', () => {
    const route = new Method({ path: '/x' }).handler(({ response }) => response.success({ ok: true }))
    const router = new Router({ path: '/group' })

    expect(route).type.toBeAssignableTo<AnyRouter>()
    expect(router).type.toBeAssignableTo<AnyRouter>()
  })

  test('a group lists the routes of controller() and of the controllers option', () => {
    const list = new Method().handler(({ response }) => response.success([]))
    const item = new Method({ path: '/:id' }).handler(({ response }) => response.noContent())
    const chained = new Router({ path: '/users' }).controller(list).controller(item)
    const declared = new Router({ path: '/users', controllers: [list, item] })

    expect(chained).type.toBe<Router<'/users', [], Responders, readonly [typeof list, typeof item]>>()
    expect(declared).type.toBe<typeof chained>()
    expect(chained).type.toBeAssignableTo<AnyRouter>()
    expect(new Router().controller(chained)).type.toBeAssignableTo<AnyRouter>()
    expect(new Router().controller).type.not.toBeCallableWith({})
    expect(RouteInspector.inspect(chained).routes).type.toBe<readonly AnyRouter[]>()
  })

  test('MethodKeys covers the supported verbs', () => {
    expect(Method.GET).type.toBe<'get'>()
    expect(Method.PUT).type.toBe<'put'>()
    expect<'get'>().type.toBeAssignableTo<MethodKeys>()
    expect<'put'>().type.toBeAssignableTo<MethodKeys>()
    expect<'trace'>().type.not.toBeAssignableTo<MethodKeys>()
  })
})

describe('rawBody route extension', () => {
  test('rawBody is a typed boolean extension', () => {
    const route = RouteInspector.extend(new Method({ path: '/upload', methods: ['post'] }), { rawBody: true })
    expect(RouteInspector.inspect(route).extensions.rawBody).type.toBe<boolean | undefined>()
    // @ts-expect-error - rawBody is a boolean
    RouteInspector.extend(new Method(), { rawBody: 'yes' })
  })
})
