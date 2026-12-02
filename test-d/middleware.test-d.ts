/* eslint-disable @typescript-eslint/no-unused-vars -- values used only by tstyche */

import {
  Middleware,
  Method,
  Router,
  type MiddlewareNext,
  RouteInspector,
  type PropsOf
} from '@asterflow/router'
import type { MiddlewareOutput } from '../packages/router/src/types/middleware'
import type { Responders } from '@asterflow/response'
import { describe, expect, test } from 'tstyche'

const auth = new Middleware<Responders, 'auth', { user: { id: number } }>({
  name: 'auth',
  onRun({ next }) {
    return next({ user: { id: 1 } })
  }
})

describe('Middleware', () => {
  test('name and context are preserved', () => {
    expect(auth.name).type.toBe<'auth'>()
    expect<MiddlewareOutput<[typeof auth]>>().type.toBe<{ user: { id: number } }>()
  })

  test('next accepts the declared parameters', () => {
    expect<MiddlewareNext>().type.toBeCallableWith({ user: { id: 1 } })
  })

  test('only next() and a response are a result', () => {
    expect(Middleware).type.not.toBeConstructableWith({ name: 'deny', onRun: () => ({ status: 401, error: 'UNAUTHORIZED' }) })
    expect(Middleware).type.not.toBeConstructableWith({ name: 'deny', onRun: () => ({ user: 1 }) })
    expect(new Middleware({ name: 'branches', onRun: ({ next, response }) => Math.random() > 0.5 ? next({ user: 1 }) : response.unauthorized({ code: 'x' }) }))
      .type.toBeAssignableTo<Middleware<Responders, 'branches', { user: number }, any>>()
  })

  test('two middlewares merge their contexts', () => {
    const first = new Middleware<Responders, 'first', { first: number }>({
      name: 'first',
      onRun({ next }) {
        return next({ first: 1 })
      }
    })
    const second = new Middleware<Responders, 'second', { second: number }>({
      name: 'second',
      onRun({ next }) {
        return next({ second: 2 })
      }
    })
    const route = new Method({
      path: '/merged',
      use: [first, second]
    }).handler(({ first: a, second: b, response }) => response.success({ a, b }))
    type Arg = Parameters<PropsOf<typeof route>['handler']>[0]

    expect<Arg['first']>().type.toBe<number>()
    expect<Arg['second']>().type.toBe<number>()
  })

  test('Router keeps the middleware tuple', () => {
    const router = new Router({ path: '/api', use: [auth] })

    expect(RouteInspector.inspect(router).middlewares).type.toBe<readonly [typeof auth]>()
  })
})
