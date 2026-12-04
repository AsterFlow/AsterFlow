/* eslint-disable @typescript-eslint/no-unused-vars -- values used only by tstyche */

import { Method, Middleware, Router, type MethodClass, type MethodProps, type PropsOf } from '@asterflow/router'
import { AsterFlow, type InferRoutesContext, type RouteResponses } from 'asterflow'
import { describe, expect, test } from 'tstyche'
import { z } from 'zod'

const auth = new Middleware({
  name: 'auth',
  onRun: ({ request, response, next }) => request.getHeader('x-user') ? next({ user: { username: 'ana' } }) : response.unauthorized({ error: 'no' })
})
const audit = new Middleware({ name: 'audit', onRun: ({ next }) => next({ trace: 'a' }) })
const params = z.object({ id: z.coerce.number() })
const query = z.object({ notify: z.enum(['true', 'false']) })
const schema = z.object({ name: z.string() })

const declared = new Method({
  path: '/users/:id',
  type: Method.PATCH,
  use: [auth],
  params,
  query,
  schema,
  async handler({ user, params: { id }, query: { notify }, schema: { name }, url, response }) {
    expect(user).type.toBe<{ username: string }>()
    expect(id).type.toBe<number>()
    expect(notify).type.toBe<'true' | 'false'>()
    expect(name).type.toBe<string>()
    expect(url.getParams()).type.toBe<{ id: string }>()
    return notify === 'true' ? response.success({ id, name }) : response.notFound({ id })
  }
})
const chained = new Method({ path: '/users/:id' }).type(Method.PATCH).use(auth).params(params).query(query).schema(schema)
  .handler(async ({ params: { id }, query: { notify }, schema: { name }, response }) => notify === 'true' ? response.success({ id, name }) : response.notFound({ id }))

describe('new Method({ ..., handler })', () => {
  test('is typed as the chain', () => {
    expect<PropsOf<typeof declared>['path']>().type.toBe<PropsOf<typeof chained>['path']>()
    expect<PropsOf<typeof declared>['methods']>().type.toBe<readonly ['patch']>()
    expect<PropsOf<typeof declared>['middlewares']>().type.toBe<PropsOf<typeof chained>['middlewares']>()
    expect<PropsOf<typeof declared>['schema']>().type.toBe<typeof schema>()
    expect<RouteResponses<typeof declared>>().type.toBe<RouteResponses<typeof chained>>()
    expect<RouteResponses<typeof declared>>().type.toBe<{ status: 200, body: { id: number, name: string } } | { status: 404, body: { id: number } } | { status: 401, body: { error: string } }>()
  })

  test('one value or a list in type and use, in any order', () => {
    const route = new Method({
      handler: ({ user, trace, response }) => {
        expect(user.username).type.toBe<string>()
        expect(trace).type.toBe<string>()
        return response.noContent()
      },
      use: [auth, audit],
      type: ['get', Method.POST]
    })
    new Method({ use: audit, handler: ({ trace, response }) => response.success({ trace }) })
    expect<PropsOf<typeof route>['methods']>().type.toBe<readonly ['get', 'post']>()
  })

  test('is finished with handler and a builder without it', () => {
    expect(declared).type.not.toHaveProperty('use')
    expect(new Method({ type: 'post' })).type.toHaveProperty('handler')
    expect(new Method()).type.toBeAssignableTo<MethodClass<MethodProps>>()
    const failing = new Method({ handler: () => { throw new Error('x') } })
    expect(failing).type.not.toHaveProperty('use')
  })

  test('works in an app and in a group', () => {
    const app = new AsterFlow().controller(declared).controller(new Router({ path: '/v1', controllers: [declared] }))
    expect<keyof InferRoutesContext<typeof app.routes>>().type.toBe<'/users/:id' | '/v1/users/:id'>()
  })

  test('refuses wrong options', () => {
    // @ts-expect-error - a plain object is not a response
    new Method({ handler: () => ({ ok: true }) })
    // @ts-expect-error - the handler returns nothing
    new Method({ handler: () => {} })
    // @ts-expect-error - unknown verb
    new Method({ type: 'trace' })
    // @ts-expect-error - renamed to `type`
    new Method({ methods: ['get'] })
    // @ts-expect-error - `missing` is in no middleware
    new Method({ use: auth, handler: ({ missing, response }) => response.success({ missing }) })
  })
})
