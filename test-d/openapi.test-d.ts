import { AsterFlow } from 'asterflow'
import { Method, type MethodClass, type MethodProps, type RouteExtensions } from '@asterflow/router'
import defaultPlugin, {
  OpenApiBuilder,
  OpenApiService,
  RoutePath,
  SchemaConverter,
  openapiPlugin,
  type JsonSchema,
  type OpenAPIObject,
  type OpenApiContext,
  type OpenApiRequestLike,
  type OpenApiRouteMeta
} from '@asterflow/openapi'
import { z } from 'zod'
import { describe, expect, test } from 'tstyche'

describe('openapi types', () => {
  test('route extension keeps the builder chain', () => {
    const route = new Method({ path: '/a' }).openapi({
      summary: 'x',
      responses: { 200: z.string(), '2XX': { description: 'ok' }, default: { description: 'err' } }
    })

    expect(route).type.toBeAssignableTo<MethodClass>()
    const handled = route.handler(({ response }) => response.success({ ok: true }))
    expect(handled).type.toBeAssignableTo<Method<MethodProps>>()
    expect(handled.extensions.openapi).type.toBe<OpenApiRouteMeta | undefined>()
  })

  test('route extension rejects bad metadata', () => {
    expect(new Method({ path: '/a' }).openapi).type.not.toBeCallableWith({ deprecated: 'yes' })
    expect(new Method({ path: '/a' }).openapi).type.not.toBeCallableWith({ unknownKey: true })
    expect(new Method({ path: '/a' }).openapi).type.not.toBeCallableWith({ responses: { '6XX': { description: 'x' } } })
    expect(new Method({ path: '/a' }).openapi).type.not.toBeCallableWith({ responses: { 42: { description: 'x' } } })
    expect(new Method({ path: '/a' }).openapi).type.not.toBeCallableWith({ responses: { 999: { description: 'x' } } })
    expect(new Method({ path: '/a' }).openapi).type.toBeCallableWith({ responses: { 100: { description: 'x' }, 599: { description: 'x' }, '5XX': {} } })
  })

  test('RouteExtensions carries the metadata', () => {
    expect<RouteExtensions['openapi']>().type.toBe<OpenApiRouteMeta | undefined>()
  })

  test('schema inference survives .openapi()', () => {
    new Method({ path: '/a', methods: ['post'], schema: z.object({ name: z.string() }) })
      .openapi({ summary: 'Create' })
      .handler(({ schema, response }) => {
        expect(schema).type.toBe<{ name: string }>()
        return response.success({ ok: true })
      })
  })

  test('plugin config and app extension', () => {
    const app = new AsterFlow().use(openapiPlugin, { info: { title: 'T' } })

    expect(app.openapi).type.toBe<OpenApiService>()
    expect(app.openapi.document()).type.toBe<OpenAPIObject>()
    expect(app.openapi.toJSON()).type.toBe<string>()
    expect(app.openapi.html()).type.toBe<string>()
    expect(app.openapi.cspHash()).type.toBe<string>()
    expect(new AsterFlow().use).type.not.toBeCallableWith(openapiPlugin, { jsonPath: 1 })
    expect(defaultPlugin).type.toBe(openapiPlugin)
  })

  test('plugin config shape', () => {
    const app = new AsterFlow()
    expect(app.use).type.toBeCallableWith(openapiPlugin, {
      enabled: false,
      docsPath: false,
      jsonPath: false,
      exclude: [/x/, '/health'],
      convertSchema: () => undefined,
      middlewareSecurity: { auth: [{ bearer: ['admin'] }] },
      headers: { 'Cache-Control': 'max-age=60', 'Content-Security-Policy': false },
      authorize: async (request: OpenApiRequestLike) => request.getHeaders().authorization === 'ok',
      docs: { nonce: (request: OpenApiRequestLike) => request.url.getPathname(), integrity: false, headers: { 'Referrer-Policy': false } }
    })
    expect(app.use).type.toBeCallableWith(openapiPlugin, { docs: { nonce: 'fixed' }, convertSchema: () => ({ type: 'string' }) })
    expect(app.use).type.not.toBeCallableWith(openapiPlugin, { convertSchema: () => 1 })
    expect(app.use).type.not.toBeCallableWith(openapiPlugin, { exclude: [1] })
    expect(app.use).type.not.toBeCallableWith(openapiPlugin, { docs: { nonce: 1 } })
    expect(app.use).type.not.toBeCallableWith(openapiPlugin, { middlewareSecurity: { auth: { bearer: [] } } })
    expect(app.use).type.not.toBeCallableWith(openapiPlugin, { headers: { 'X-A': true } })
  })

  test('public classes', () => {
    expect(new SchemaConverter().convert(z.string())).type.toBe<JsonSchema>()
    expect(new RoutePath('/a').variants[0]?.key).type.toBe<string | undefined>()
    expect(OpenApiBuilder.operationIdFor('get', '/a')).type.toBe<string>()
    expect(SchemaConverter.jsonDefault(1n)).type.toBe<{ value: unknown } | undefined>()
    expect(OpenApiService.from).type.toBeCallableWith({ info: { title: 'x' } })
    expect(OpenApiService.from({} satisfies OpenApiContext)).type.toBe<OpenApiService | undefined>()
  })
})
