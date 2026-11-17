/* eslint-disable @typescript-eslint/no-unused-vars -- valores usados apenas pelo tstyche */

import {
  Middleware,
  Method,
  Router,
  type MiddlewareNext,
  type MiddlewareOutput
} from '@asterflow/router'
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
    type Arg = Parameters<ReturnType<typeof route.getHandler>>[0]

    expect<Arg['first']>().type.toBe<number>()
    expect<Arg['second']>().type.toBe<number>()
  })

  test('Router keeps the middleware tuple', () => {
    const router = new Router({ path: '/api', use: [auth] })

    expect(router.middlewares).type.toBe<readonly [typeof auth]>()
  })
})
