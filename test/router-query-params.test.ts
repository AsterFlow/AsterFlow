import { describe, expect, test } from 'bun:test'
import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { Adapter, Runtime } from '@asterflow/adapter'
import { fsRoutingPlugin } from '@asterflow/fs'
import { openapiPlugin } from '@asterflow/openapi'
import { AsterRequest } from '@asterflow/request'
import { AsterResponse } from '@asterflow/response'
import { Method, Middleware, RouteInspector } from '@asterflow/router'
import { AsterFlow } from 'asterflow'
import { kfg } from '@asterflow/kfg'
import { c } from 'kfg'
import { z } from 'zod'
import { z as z4 } from 'zod4'

interface DispatchApp {
  listen(...args: never[]): unknown
  driver: { dispatch<T>(request: AsterRequest, send: (response: AsterResponse) => T | Promise<T>): Promise<T | undefined> }
}

function makeApp() {
  return new AsterFlow({ driver: new Adapter({ runtime: Runtime.Node, listen: () => {} }) })
}

async function send(app: DispatchApp, pathname: string, method = 'GET'): Promise<Response> {
  const req = new AsterRequest(new IncomingMessage(new Socket()), {
    getBody: async () => undefined,
    getHeaders: () => ({}),
    getMethod: () => method,
    getTarget: () => pathname
  })
  const res = await app.driver.dispatch(req, (out) => out.toResponse())
  if (!res) throw new Error(`No response returned for ${method} ${pathname}`)
  return res
}

describe('Method.query() and Method.params()', () => {
  test('validates query params with zod 3 (defaults, coercion, repeated keys, prototype safety, 422)', async () => {
    const querySchema = z.object({
      variant: z.enum(['processed', 'thumbnail']).default('processed'),
      limit: z.coerce.number().int().min(1).max(100).default(20),
      tag: z.union([z.string(), z.array(z.string())]).optional()
    })

    const app = makeApp().controller(
      new Method({ path: '/items' })
        .query(querySchema)
        .handler(({ query, response }) => response.success(query))
    )
    await Reflect.apply(app.listen, app, [{}])

    const def = await send(app, '/items')
    expect(def.status).toBe(200)
    expect(await def.json()).toEqual({ variant: 'processed', limit: 20 })

    const ok = await send(app, '/items?variant=thumbnail&limit=5&tag=a&tag=b&__proto__=polluted')
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ variant: 'thumbnail', limit: 5, tag: ['a', 'b'] })

    const bad = await send(app, '/items?variant=unknown&limit=0')
    expect(bad.status).toBe(422)
    const body = await bad.json() as { code: string, details: { issues: { path: string[] }[] } }
    expect(body.code).toBe('VALIDATION_FAILED')
    expect(body.details.issues.map((issue) => issue.path.join('.'))).toEqual(['variant', 'limit'])
  })

  test('validates path params and query together with @asterflow/fs mount', async () => {
    const paramsSchema = z.object({ id: z.coerce.number().int().positive() })
    const querySchema = z.object({ variant: z.enum(['processed', 'thumbnail']).default('processed') })

    const route = new Method()
      .params(paramsSchema)
      .query(querySchema)
      .handler(({ params, query, response }) => response.success({ id: params.id, variant: query.variant }))

    RouteInspector.mount(route, '/v1/records/:id/media')

    const app = makeApp().use(fsRoutingPlugin, { routes: [route] })
    await Reflect.apply(app.listen, app, [{}])

    const ok = await send(app, '/v1/records/42/media?variant=thumbnail')
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ id: 42, variant: 'thumbnail' })

    const badParam = await send(app, '/v1/records/abc/media')
    expect(badParam.status).toBe(422)
    const body = await badParam.json() as { code: string, details: { issues: { path: string[] }[] } }
    expect(body.code).toBe('VALIDATION_FAILED')
    expect(body.details.issues[0]?.path).toEqual(['id'])
  })

  test('supports zod 4, kfg schemas and constructor options', async () => {
    const z4Query = z4.object({ page: z4.coerce.number().int().min(1).default(1) })
    const kfgParams = kfg(c.object({ slug: c.string({ minLength: 2 }) }))

    const app = makeApp()
      .controller(new Method({ path: '/z4', query: z4Query }).handler(({ query, response }) => response.success(query)))
      .controller(new Method({ path: '/kfg/:slug', params: kfgParams }).handler(({ params, response }) => response.success(params)))
    await Reflect.apply(app.listen, app, [{}])

    const r1 = await send(app, '/z4?page=3')
    expect(r1.status).toBe(200)
    expect(await r1.json()).toEqual({ page: 3 })

    const r2 = await send(app, '/kfg/ok')
    expect(r2.status).toBe(200)
    expect(await r2.json()).toEqual({ slug: 'ok' })

    const r3 = await send(app, '/kfg/a')
    expect(r3.status).toBe(422)
  })

  test('preserves middleware next({ query }) when .query() is not used', async () => {
    const legacy = new Middleware({
      name: 'legacyQuery',
      onRun: ({ request, next }) => next({ query: { q: request.getQuery('q') ?? '' } })
    })

    const app = makeApp().controller(
      new Method({ path: '/legacy' }).use(legacy).handler(({ query, response }) => response.success(query))
    )
    await Reflect.apply(app.listen, app, [{}])

    const res = await send(app, '/legacy?q=cerrado')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ q: 'cerrado' })
  })

  test('throws TypeError when invalid schema is passed to .query() or .params()', () => {
    expect(() => new Method().query({} as never)).toThrow(TypeError)
    expect(() => new Method().params('invalid' as never)).toThrow(TypeError)
    expect(() => new Method({ query: {} as never })).toThrow(TypeError)
    expect(() => new Method({ params: 123 as never })).toThrow(TypeError)
  })

  test('documents .params() and .query() automatically in @asterflow/openapi', async () => {
    const route = new Method({ path: '/v1/records/:id/media' })
      .params(z.object({ id: z.coerce.number().int().positive() }))
      .query(z.object({ variant: z.enum(['processed', 'thumbnail']).default('processed') }))
      .handler(({ response }) => response.success({}))

    const app = makeApp()
      .use(openapiPlugin, { info: { title: 'Test', version: '1.0.0' } })
      .controller(route)
    await Reflect.apply(app.listen, app, [{}])

    const doc = app.openapi.document()
    const op = doc.paths['/v1/records/{id}/media']!.get!
    const idParam = op.parameters?.find((p) => p.in === 'path' && p.name === 'id')
    const variantParam = op.parameters?.find((p) => p.in === 'query' && p.name === 'variant')
    expect(idParam?.required).toBe(true)
    expect(idParam?.schema?.type).toBe('integer')
    expect(variantParam?.schema?.enum).toEqual(['processed', 'thumbnail'])
    expect(op.responses['422']).toBeDefined()
  })
})
