import { describe, expect, test } from 'bun:test'
import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { Adapter, Runtime } from '@asterflow/adapter'
import { AsterRequest } from '@asterflow/request'
import { Method } from '@asterflow/router'
import { AsterFlow } from 'asterflow'
import { z } from 'zod'
import { z as z4 } from 'zod4'

interface DispatchApp {
  listen(...args: never[]): unknown
  driver: { dispatch<T>(request: AsterRequest, send: (response: import('@asterflow/response').AsterResponse) => T | Promise<T>): Promise<T | undefined> }
}

const makeApp = () => new AsterFlow({ driver: new Adapter({ runtime: Runtime.Node, listen: () => {} }) })

async function send(app: DispatchApp, target: string, body?: unknown): Promise<Response> {
  const req = new AsterRequest(new IncomingMessage(new Socket()), {
    getBody: async () => body,
    getHeaders: (): Record<string, string> => body === undefined ? {} : { 'content-type': 'application/json' },
    getMethod: () => body === undefined ? 'GET' : 'POST',
    getTarget: () => target
  })
  const res = await app.driver.dispatch(req, (out) => out.toResponse())
  if (!res) throw new Error(`No response for ${target}`)
  return res
}

const params = z.object({ id: z.coerce.number().int().min(1) })
const query = z.object({ limit: z.coerce.number().default(20), sort: z.enum(['asc', 'desc']).optional() })
const schema = z.object({ title: z.string().min(1).transform((title) => title.toUpperCase()), tags: z.array(z.string()).default([]) })

describe.each([
  ['options form', new Method({ path: '/items/:id', type: 'post', params, query, schema, handler: ({ params, query, schema, response }) => response.success({ params, query, schema }) })],
  ['chain form', new Method({ path: '/items/:id', type: 'post' }).params(params).query(query).schema(schema).handler(({ params, query, schema, response }) => response.success({ params, query, schema }))]
])('zod routes, %s', (_, route) => {
  test('coerces params and query, applies defaults and transforms, drops unknown keys', async () => {
    const app = makeApp().controller(route)
    await Reflect.apply(app.listen, app, [{}])
    const ok = await send(app, '/items/7?sort=asc', { title: 'a', extra: true })
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ params: { id: 7 }, query: { limit: 20, sort: 'asc' }, schema: { title: 'A', tags: [] } })
  })

  test('answers 422 with the issues and their paths', async () => {
    const app = makeApp().controller(route)
    await Reflect.apply(app.listen, app, [{}])
    const params = await send(app, '/items/0', { title: 'a' })
    expect(params.status).toBe(422)
    const paramsBody = await params.json() as { code: string, details: { issues: { path: (string | number)[], code: string }[] } }
    expect(paramsBody.code).toBe('VALIDATION_FAILED')
    expect(paramsBody.details.issues.map(({ path, code }) => ({ path, code }))).toEqual([{ path: ['id'], code: 'too_small' }])
    const query = await send(app, '/items/1?sort=up', { title: 'a' })
    expect(query.status).toBe(422)
    expect(((await query.json()) as typeof paramsBody).details.issues.map(({ path }) => path)).toEqual([['sort']])
    const body = await send(app, '/items/1', { title: '', tags: ['a', 2] })
    expect(body.status).toBe(422)
    expect(((await body.json()) as typeof paramsBody).details.issues.map(({ path }) => path)).toEqual([['title'], ['tags', 1]])
  })
})

test('zod 4 works the same in a route', async () => {
  const app = makeApp().controller(new Method({ path: '/n' }).query(z4.object({ n: z4.coerce.number() })).handler(({ query, response }) => response.success(query)))
  await Reflect.apply(app.listen, app, [{}])
  expect(await (await send(app, '/n?n=2')).json()).toEqual({ n: 2 })
  expect((await send(app, '/n?n=x')).status).toBe(422)
})

test('an async refinement is never accepted: the request fails instead of passing unchecked', async () => {
  const app = makeApp().controller(new Method({ path: '/a', type: 'post', schema: z.object({ n: z.number() }).refine(async () => false), handler: ({ response }) => response.success({ ok: true }) }))
  await Reflect.apply(app.listen, app, [{}])
  const res = await send(app, '/a', { n: 1 })
  expect(res.status).toBe(500)
})
