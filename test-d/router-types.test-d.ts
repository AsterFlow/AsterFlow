import {
  Method,
  Router,
  type AnyRouter,
  type JoinRouterPath,
  type MethodKeys,
  type NormalizeRoutePath,
  type NormalizeRouterPrefix,
  type RouterOptions,
  type StripRouteGroups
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
    expect(router.prefix).type.toBe<'/api'>()
  })

  test('finished Method and Router satisfy AnyRouter', () => {
    const route = new Method({ path: '/x' }).handler(({ response }) => response.success({ ok: true }))
    const router = new Router({ path: '/group' })

    expect(route).type.toBeAssignableTo<AnyRouter>()
    expect(router).type.toBeAssignableTo<AnyRouter>()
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
    const route = new Method({ path: '/upload', methods: ['post'] }).extend({ rawBody: true })
    expect(route.extensions.rawBody).type.toBe<boolean | undefined>()
    // @ts-expect-error - rawBody is a boolean
    new Method().extend({ rawBody: 'yes' })
  })
})
