import { describe, expect, test } from 'bun:test'
import { z } from 'zod'
import { AsterFlow } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import { createBunRequest } from '../packages/request/src/index'
import { Method, Middleware, RouteInspector, Router, type AnyRouter } from '../packages/router/src/index'

const auth = new Middleware({ name: 'auth', onRun: ({ request, response, next }) => request.getHeader('x-user') ? next({ user: 'ana' }) : response.unauthorized({ error: 'no' }) })
const params = z.object({ id: z.coerce.number() })
const query = z.object({ notify: z.enum(['true', 'false']) })
const schema = z.object({ name: z.string().trim().min(2) })

const chained = new Method({ path: '/users/:id' }).type(Method.PATCH).use(auth).params(params).query(query).schema(schema)
  .handler(({ user, params: { id }, query: { notify }, schema: { name }, response }) => response.success({ user, id, notify, name }))
const declared = new Method({
  path: '/users/:id',
  type: Method.PATCH,
  use: [auth],
  params,
  query,
  schema,
  async handler({ user, params: { id }, query: { notify }, schema: { name }, response }) {
    return response.success({ user, id, notify, name })
  }
})

async function send(route: AnyRouter, path: string, body: object, headers: Record<string, string> = { 'x-user': '1' }) {
  const app = new AsterFlow({ driver: adapters.bun }).controller(route)
  const request = new Request(`http://t${path}`, { method: 'PATCH', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } })
  const response = await app.driver.dispatch(createBunRequest(request), (sent) => sent)
  return { status: response?.getStatus(), body: response?.serialize().body }
}

describe('new Method({ ..., handler }) answers as the chain', () => {
  const cases: [string, number, Parameters<typeof send> extends [unknown, ...infer Rest] ? Rest : never][] = [
    ['valid', 200, ['/users/7?notify=true', { name: ' Ana ' }]],
    ['without credentials', 401, ['/users/7?notify=true', { name: 'Ana' }, {}]],
    ['invalid params', 422, ['/users/x?notify=true', { name: 'Ana' }]],
    ['invalid query', 422, ['/users/7', { name: 'Ana' }]],
    ['invalid body', 422, ['/users/7?notify=true', { name: 'A' }]]
  ]
  for (const [name, status, args] of cases) {
    test(name, async () => {
      const result = await send(declared, ...args)
      expect(result.status).toBe(status)
      expect(result).toEqual(await send(chained, ...args))
    })
  }
})

test('type and use take one value or a list', () => {
  const one = RouteInspector.inspect(new Method({ type: 'post', use: auth }))
  const list = RouteInspector.inspect(new Method({ type: ['get', 'post'], use: [auth, auth] }))
  expect([one.methods, one.middlewares]).toEqual([['post'], [auth]])
  expect([list.methods, list.middlewares]).toEqual([['get', 'post'], [auth, auth]])
  expect(RouteInspector.inspect(new Method()).methods).toEqual(['get'])
})

test('a declared route goes in a group', async () => {
  expect((await send(new Router({ path: '/v1', controllers: [declared] }), '/v1/users/7?notify=false', { name: 'Ana' })).status).toBe(200)
})

test('wrong options throw', () => {
  expect(() => new Method({ handler: 1 as never })).toThrow('must be a function')
  expect(() => new Method({ methods: ['get'] } as never)).toThrow('is now new Method({ type })')
  expect(() => new Method({ type: 'trace' as never })).toThrow('Unknown HTTP verb')
  expect(() => new Method({ type: [] })).toThrow('Unknown HTTP verb')
})
