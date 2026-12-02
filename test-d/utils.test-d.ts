/* eslint-disable @typescript-eslint/no-unused-vars -- valores usados apenas pelo tstyche */

import { Runtime } from '@asterflow/adapter'
import {
  Middleware,
  type AnyMiddleware,
  type FlattenUse,
  type MergeProps,
  type MethodHandler,
  type NormalizeMethods,
  type Prettify,
  type Route
} from '@asterflow/router'
import type { ExtendedRequest, SpreadMiddlewareContext } from '../packages/router/src/types/method'
import type { UnionToIntersection } from 'asterflow'
import type { Responders } from '@asterflow/response'
import { describe, expect, test } from 'tstyche'

const auth = new Middleware<Responders, 'auth', { user: string }>({
  name: 'auth',
  onRun({ next }) {
    return next({ user: 'me' })
  }
})

describe('router type utilities', () => {
  test('Prettify and MergeProps flatten object types', () => {
    expect<Prettify<{ a: 1 } & { b: 2 }>>().type.toBe<{ a: 1, b: 2 }>()
    expect<MergeProps<{ a: 1, b: 2 }, { b: 3 }>>().type.toBe<{ a: 1, b: 3 }>()
  })

  test('UnionToIntersection combines variants', () => {
    type Merged = UnionToIntersection<{ a: 1 } | { b: 2 }>

    expect<Merged['a']>().type.toBe<1>()
    expect<Merged['b']>().type.toBe<2>()
  })

  test('FlattenUse flattens variadic middleware inputs', () => {
    expect<FlattenUse<[typeof auth, [typeof auth]]>>().type.toBe<[typeof auth, typeof auth]>()
  })

  test('NormalizeMethods normalizes verbs', () => {
    expect<NormalizeMethods<'post'>>().type.toBe<readonly ['post']>()
    expect<NormalizeMethods<['get', 'put']>>().type.toBe<['get', 'put']>()
  })

  test('SpreadMiddlewareContext omits handler base keys', () => {
    type Context = { user: string, request: unknown, response: unknown }

    expect<SpreadMiddlewareContext<Context>>().type.toBe<{ user: string }>()
  })

  test('Route and MethodHandler carry route typing', () => {
    type Props = Route<{ path: '/x' }>

    expect<Props['path']>().type.toBe<'/x'>()
    expect<Props['methods']>().type.toBe<readonly ['get']>()
    expect<MethodHandler<Props>>().type.toBeAssignableTo<(...args: never[]) => unknown>()
  })

  test('ExtendedRequest replaces request keys', () => {
    type Extended = ExtendedRequest<Runtime.Node, { user: string }>

    expect<Extended['user']>().type.toBe<string>()
    expect<AnyMiddleware>().type.toBe<AnyMiddleware>()
  })
})
