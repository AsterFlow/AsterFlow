import { describe, expect, mock, spyOn, test } from 'bun:test'
import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { join } from 'node:path'
import { Adapter, Runtime } from '@asterflow/adapter'
import { openapiPlugin } from '@asterflow/openapi'
import { AsterRequest, Request } from '@asterflow/request'
import { Method, validate, vendor, type SchemaIssue } from '@asterflow/router'
import { AsterFlow } from 'asterflow'
import { Type } from 'typebox'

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

function issuesOf(schema: Parameters<typeof validate>[0], value: unknown): SchemaIssue[] {
  const result = validate(schema, value)
  if (result.success) throw new Error('expected a failure')
  return result.issues
}

describe('validate with TypeBox', () => {
  const user = Type.Object({
    id: Type.Number(),
    name: Type.String({ default: 'anon' }),
    tags: Type.Optional(Type.Array(Type.Boolean()))
  })

  test('vendor is typebox', () => {
    expect(vendor(user)).toBe('typebox')
  })

  test('applies defaults, converts strings, drops unknown keys and keeps the input', () => {
    const input = Object.freeze({ id: '3', extra: 1, tags: Object.freeze(['true']) })
    expect(validate(user, input)).toEqual({ success: true, data: { id: 3, name: 'anon', tags: [true] } })
    expect(input).toEqual({ id: '3', extra: 1, tags: ['true'] })
  })

  test('reports path, message and code, one issue per missing key', () => {
    expect(issuesOf(Type.Object({ a: Type.String(), b: Type.String() }), {})).toEqual([
      { path: ['a'], message: 'Required', code: 'required' },
      { path: ['b'], message: 'Required', code: 'required' }
    ])
    const issues = issuesOf(user, { id: 'x', tags: [true, 'no'] })
    expect(issues.map(({ path, code }) => ({ path, code }))).toEqual([
      { path: ['id'], code: 'type' },
      { path: ['tags', 1], code: 'type' }
    ])
    expect(Object.keys(issues[0]!).sort()).toEqual(['code', 'message', 'path'])
  })

  test('never repeats the received value', () => {
    const schema = Type.Object({ role: Type.Union([Type.Literal('user'), Type.Literal('guest')]), id: Type.String({ format: 'email' }) })
    expect(JSON.stringify(issuesOf(schema, { role: 's3cret$&', id: 's3cret$&' }))).not.toContain('s3cret')
  })

  test('decodes codecs, and a codec that throws is an issue', () => {
    const date = Type.Codec(Type.String()).Decode((value) => new Date(value)).Encode((value) => value.toISOString())
    expect(validate(date, '2020-01-01T00:00:00.000Z')).toEqual({ success: true, data: new Date('2020-01-01T00:00:00.000Z') })
    const failing = Type.Codec(Type.String()).Decode(() => { throw new Error('bad') }).Encode(String)
    expect(issuesOf(failing, 'x')).toEqual([{ path: [], message: 'bad', code: 'custom' }])
  })

  test('a codec that throws keeps the path of its field', () => {
    const failing = Type.Codec(Type.Number()).Decode(() => { throw new Error('bad age') }).Encode(Number)
    const date = Type.Codec(Type.String()).Decode((value) => new Date(value)).Encode((value) => value.toISOString())
    const schema = Type.Object({ user: Type.Object({ age: failing, name: Type.String() }), at: date })
    expect(issuesOf(schema, { user: { age: 1, name: 'a' }, at: '2020-01-01' })).toEqual([{ path: ['user', 'age'], message: 'bad age', code: 'custom' }])
    const strict = Type.Codec(Type.String()).Decode((value) => { if (value === 'x') throw new Error('no x'); return value }).Encode(String)
    expect(issuesOf(Type.Object({ list: Type.Array(strict) }), { list: ['a', 'x'] })).toEqual([{ path: ['list', 1], message: 'no x', code: 'custom' }])
    expect(issuesOf(Type.Tuple([Type.String(), strict]), ['x', 'x'])).toEqual([{ path: [1], message: 'no x', code: 'custom' }])
    expect(issuesOf(Type.Object({ either: Type.Union([strict, Type.Number()]) }), { either: 'x' })).toEqual([{ path: ['either'], message: 'no x', code: 'custom' }])
    const odd = Type.Codec(Type.String()).Decode(() => { throw 'odd' as unknown as Error }).Encode(String)
    expect(issuesOf(Type.Object({ odd }), { odd: 'a' })).toEqual([{ path: ['odd'], message: 'Decode failed', code: 'custom' }])
    expect(validate(Type.Object({ list: Type.Array(strict), at: date }), { list: ['a'], at: '2020-01-01T00:00:00.000Z' }))
      .toEqual({ success: true, data: { list: ['a'], at: new Date('2020-01-01T00:00:00.000Z') } })
  })

  test('decoding never touches the input', () => {
    const date = Type.Codec(Type.String()).Decode((value) => new Date(value)).Encode((value) => value.toISOString())
    const input = { at: '2020-01-01T00:00:00.000Z', extra: true }
    validate(Type.Object({ at: date, n: Type.Number({ default: 1 }) }), input)
    expect(input).toEqual({ at: '2020-01-01T00:00:00.000Z', extra: true })
  })

  test('compiles each schema once', async () => {
    const compile = await import('typebox/compile')
    const schema = Type.Object({ once: Type.String() })
    const spy = spyOn(compile, 'Compile')
    try {
      vendor(schema)
      validate(schema, { once: 'a' })
      validate(schema, { once: 'b' })
      expect(spy).toHaveBeenCalledTimes(1)
    } finally {
      spy.mockRestore()
    }
  })
})

test('works without any extra import, in a fresh process', () => {
  const script = 'import { validate } from \'@asterflow/router\'; import { Type } from \'typebox\'; console.log(JSON.stringify(validate(Type.Object({ n: Type.Number() }), { n: \'2\' })))'
  const result = Bun.spawnSync([process.execPath, '-e', script], { cwd: join(import.meta.dir, '..') })
  expect(result.stderr.toString()).toBe('')
  expect(JSON.parse(result.stdout.toString())).toEqual({ success: true, data: { n: 2 } })
})

test('without typebox installed, a TypeBox schema is a clear TypeError', async () => {
  const real = { ...await import('typebox/compile') }
  // The module is already loaded here, so the mock fails on its first use instead of on `require()`.
  mock.module('typebox/compile', () => ({ get Compile(): never { throw new Error('Cannot find module \'typebox/compile\'') } }))
  try {
    expect(() => vendor(Type.Object({ missing: Type.String() }))).toThrow(new TypeError('TypeBox schema found but "typebox" is not installed: bun add typebox'))
  } finally {
    mock.module('typebox/compile', () => real)
  }
  expect(validate(Type.Object({ n: Type.Number() }), { n: 1 })).toEqual({ success: true, data: { n: 1 } })
})

test('@sinclair/typebox schemas are refused with a clear message', () => {
  expect(() => vendor({ [Symbol.for('TypeBox.Kind')]: 'String', type: 'string' })).toThrow('@sinclair/typebox is not supported')
})

describe('routes with TypeBox schemas', () => {
  const route = new Method({
    path: '/items/:id',
    type: 'post',
    params: Type.Object({ id: Type.Integer({ minimum: 1 }) }),
    query: Type.Object({ limit: Type.Number({ default: 20 }), active: Type.Optional(Type.Boolean()) }),
    schema: Type.Object({ title: Type.String({ minLength: 1 }) })
  }).handler(({ params, query, schema, response }) => response.success({ params, query, schema }))

  test('params, query and body are converted and validated, with a 422 on failure', async () => {
    const app = makeApp().controller(route)
    await Reflect.apply(app.listen, app, [{}])

    const ok = await send(app, '/items/7?active=true', { title: 'a' })
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ params: { id: 7 }, query: { limit: 20, active: true }, schema: { title: 'a' } })

    const bad = await send(app, '/items/0?limit=x', { title: '' })
    expect(bad.status).toBe(422)
    const body = await bad.json() as { code: string, details: { issues: { path: string[] }[] } }
    expect(body.code).toBe('VALIDATION_FAILED')
    expect(body.details.issues.map((issue) => issue.path.join('.'))).toEqual(['id'])
  })

  test('chain form validates the same way', async () => {
    const app = makeApp().controller(new Method({ path: '/n' }).query(Type.Object({ n: Type.Number() })).handler(({ query, response }) => response.success(query)))
    await Reflect.apply(app.listen, app, [{}])
    expect(await (await send(app, '/n?n=2')).json()).toEqual({ n: 2 })
    expect((await send(app, '/n')).status).toBe(422)
  })

  test('OpenAPI documents them as plain JSON Schema', async () => {
    const app = makeApp().use(openapiPlugin, { info: { title: 'Test', version: '1.0.0' } }).controller(route)
    await Reflect.apply(app.listen, app, [{}])
    const op = app.openapi.document().paths['/items/{id}']!.post!
    expect(op.parameters?.find((p) => p.name === 'id')).toMatchObject({ in: 'path', required: true, schema: { type: 'integer', minimum: 1 } })
    expect(op.parameters?.find((p) => p.name === 'limit')).toMatchObject({ in: 'query', required: false, schema: { type: 'number', default: 20 } })
    expect(op.requestBody).toMatchObject({ required: true, content: { 'application/json': { schema: { type: 'object', properties: { title: { type: 'string', minLength: 1 } }, required: ['title'] } } } })
    expect(JSON.stringify(op)).not.toContain('~')
  })
})

test('cookies take a TypeBox schema', async () => {
  const { cookiePlugin } = await import('@asterflow/cookie')
  const app = makeApp().use(cookiePlugin).controller(new Method({ path: '/me' })
    .cookies(Type.Object({ n: Type.Number() }))
    .handler(({ request, response }) => response.success({ n: request.cookies.n })))
  await Reflect.apply(app.listen, app, [{}])
  const call = (cookie?: string) => app.driver.dispatch(new (app.classes.get(Request))(new IncomingMessage(new Socket()), {
    getBody: async () => undefined,
    getHeaders: (): Record<string, string> => cookie === undefined ? {} : { cookie },
    getMethod: () => 'GET',
    getTarget: () => '/me'
  }), (out) => out.toResponse())
  expect(await (await call('n=5'))!.json()).toEqual({ n: 5 })
  expect((await call())!.status).toBe(422)
})
