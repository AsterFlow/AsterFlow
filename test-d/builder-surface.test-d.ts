/* eslint-disable @typescript-eslint/no-unused-vars -- values exist only for tstyche */
// Requirement (A): the builder only exposes building operations; internals live in `RouteInspector`.
import { AsterFlow } from 'asterflow'
import { Method, Middleware, Router, RouteInspector, type MethodProps, type RouteDefinition } from '@asterflow/router'
import '@asterflow/multipart'
import '@asterflow/jwt'
import '@asterflow/openapi'
import '@asterflow/csrf'
import { describe, expect, test } from 'tstyche'
import { z } from 'zod'

type Named<T> = Exclude<keyof T, symbol>
/**
 * Route extensions of the monorepo plugins (`MethodClass` augmentations, all in the
 * tstyche program). New plugin with an extension: add it here.
 */
type PluginExtKeys = 'auth' | 'compression' | 'cookies' | 'cors' | 'csrf' | 'helmet' | 'jwt' | 'multipart' | 'openapi' | 'proxy' | 'rateLimit' | 'ws'
type Allowed = 'type' | 'use' | 'schema' | 'query' | 'params' | 'handler' | PluginExtKeys
type Internal = 'extensions' | 'methods' | 'middlewares' | 'path' | 'name' | 'getHandler' | 'getSchema' | 'mount' | 'extend' | 'prefix' | 'routes' | 'description'

const base = new Method()
const typed = base.type(Method.POST)
const withMp = typed.multipart({ avatar: { required: true } })
const withJwt = withMp.jwt()
const auth = new Middleware({ name: 'auth', onRun: ({ next }) => next({ user: 1 }) })
const withUse = withJwt.use(auth)
const withOpenapi = withUse.openapi({ summary: 'x' })
const withCsrf = withOpenapi.csrf({ header: 'X-A' })
const withSchema = withCsrf.schema(z.object({ title: z.string() }))
const done = withSchema.handler(({ response, schema }) => response.success(schema))
const group = new Router({ path: '/users' })

describe('builder autocomplete', () => {
  test('no link exposes internals', () => {
    expect<Extract<Named<typeof base>, Internal>>().type.toBe<never>()
    expect<Extract<Named<typeof typed>, Internal>>().type.toBe<never>()
    expect<Extract<Named<typeof withMp>, Internal>>().type.toBe<never>()
    expect<Extract<Named<typeof withJwt>, Internal>>().type.toBe<never>()
    expect<Extract<Named<typeof withUse>, Internal>>().type.toBe<never>()
    expect<Extract<Named<typeof withOpenapi>, Internal>>().type.toBe<never>()
    expect<Extract<Named<typeof withCsrf>, Internal>>().type.toBe<never>()
    expect<Extract<Named<typeof withSchema>, Internal>>().type.toBe<never>()
    expect<Extract<Named<ReturnType<typeof group.path<'/x'>>>, Internal>>().type.toBe<never>()
    expect<Extract<Named<ReturnType<typeof Method.type<'get'>>>, Internal>>().type.toBe<never>()
    expect<Extract<Named<typeof group>, Exclude<Internal, 'path'>>>().type.toBe<never>()
    expect<Extract<Named<ReturnType<typeof group.type>>, Internal>>().type.toBe<never>()
  })
  test('builder exposes only operations (core + plugins): exact set', () => {
    // No named member outside `Allowed` (a new public `getMeta` breaks here).
    for (const link of [base, typed, withMp, withJwt, withUse, withOpenapi, withCsrf, withSchema] as const) {
      expect<Exclude<Named<typeof link>, Allowed>>().type.toBe<never>()
    }
    expect<Exclude<Named<ReturnType<typeof Method.type<'get'>>>, Allowed>>().type.toBe<never>()
    // Exact equality: no extra member and no missing operation.
    expect<Named<typeof base>>().type.toBe<Allowed>()
    expect<Named<typeof typed>>().type.toBe<Allowed>()
    expect<Named<typeof withSchema>>().type.toBe<Allowed>()
    expect<Named<typeof group>>().type.toBe<'type' | 'path' | 'controller'>()
    expect<Named<ReturnType<typeof group.type>>>().type.toBe<Allowed>()
  })
  test('finalized route has no named members', () => {
    expect<Named<typeof done>>().type.toBe<never>()
  })
})

describe('inference preserved', () => {
  test('request from .multipart()/.jwt() and schema reach the handler', () => {
    new Method().type(Method.POST).multipart({ avatar: { required: true } }).jwt().schema(z.object({ title: z.string() })).handler(({ request, schema, response }) => {
      expect(schema).type.toBe<{ title: string }>()
      expect(request).type.toHaveProperty('jwt')
      expect(request).type.toHaveProperty('files')
      return response.success({})
    })
  })
  test('app route context', () => {
    const route = new Method({ path: '/posts/:id' }).type(Method.PUT).handler(({ response, url }) => response.success({ id: url.getParams().id }))
    const app = new AsterFlow().controller(route)
    type Ctx = typeof app extends { routes: { add: unknown } } ? true : false
    expect<Ctx>().type.toBe<true>()
    expect(app.routes.list()).type.not.toBe<never>()
  })
  test('inspector tipado', () => {
    expect(RouteInspector.inspect(done)).type.toBeAssignableTo<RouteDefinition<MethodProps>>()
    expect(RouteInspector.inspect(done).methods).type.toBe<readonly ['post']>()
  })
})
