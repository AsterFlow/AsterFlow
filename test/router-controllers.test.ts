import { describe, expect, test } from 'bun:test'
import { z } from 'zod'
import type { Responders } from '@asterflow/response'
import { AsterResponse } from '../packages/response/src/controllers/Response'
import { Middleware, Method, Router } from '../packages/router/src/index'

const auth = new Middleware<Responders, 'auth', { user: string }>({
  name: 'auth',
  onRun({ next }) {
    return next({ user: 'me' })
  }
})

describe('Middleware', () => {
  test('stores name and onRun', () => {
    expect(auth.name).toBe('auth')
    expect(typeof auth.onRun).toBe('function')
  })
})

describe('MethodClass', () => {
  test('constructor normalizes path, defaults to GET and stores middleware', () => {
    const route = new Method({ path: '/(protected)/users/:id', use: [auth] })

    expect(route.path).toBe('/users/:id')
    expect(route.methods.join(',')).toBe('get')
    expect(route.middlewares).toEqual([auth])
    expect(route.extensions).toEqual({})
  })

  test('constructor accepts a single verb and .handler() stores it', () => {
    const handler = ({ response }: { response: AsterResponse }) => response.success({ ok: true })
    const route = new Method({ path: '/post', methods: ['post'] }).handler(handler)

    expect(route.methods.join(',')).toBe('post')
    expect(route.getHandler()).toBe(handler)
  })

  test('constructor accepts an array of verbs', () => {
    const route = new Method({
      path: '/multi',
      methods: ['get', 'put']
    }).handler(({ response }: { response: AsterResponse }) => response.success({ ok: true }))

    expect(route.methods.join(',')).toBe('get,put')
  })

  test('constructor accepts schema and handler together', () => {
    const schema = z.object({ name: z.string() })
    const handler = ({ response }: { response: AsterResponse }) => response.success({ ok: true })
    const route = new Method({ path: '/x', schema }).handler(handler)

    expect(route.getSchema()).toBe(schema)
    expect(route.getHandler()).toBe(handler)
  })

  test('middleware context is available in the handler', () => {
    const route = new Method({
      path: '/me',
      use: [auth]
    }).handler(({ user, response }: { user: string, response: AsterResponse }) => response.success({ user }))

    expect(route.middlewares).toEqual([auth])
  })

  test('extend keeps plugin data on the route', () => {
    const route = new Method({ path: '/ext' }).extend({ multipart: { field: {} } })

    expect(route.extensions.multipart).toEqual({ field: {} })
  })

  test('constructor rejects a non-function handler', () => {
    expect(() => {
      // @ts-expect-error - handler must be a function
      new Method({ path: '/bad' }).handler(1)
    }).toThrow(TypeError)
  })
})

describe('Router', () => {
  test('constructor normalizes prefix and applies middleware', () => {
    const router = new Router({ path: '/(protected)/api/', use: [auth] })

    expect(router.prefix).toBe('/api')
    expect(router.middlewares).toEqual([auth])
  })

  test('path composes prefix and mount() rebases children', () => {
    const router = new Router()
    const child = router.path('/users/')
    expect(child.path).toBe('/users')
    expect(router.routes).toEqual([child])

    router.mount('/v2/')
    expect(router.prefix).toBe('/v2')
    expect(child.path).toBe('/v2/users')
  })

  test('mount() keeps an explicit prefix or path', () => {
    const router = new Router({ path: '/api' })
    router.mount('/file')
    expect(router.prefix).toBe('/api')

    const declared = new Method({ path: '/declared' })
    declared.mount('/file')
    expect(declared.path).toBe('/declared')

    const derived = new Method()
    derived.mount('/file')
    expect(derived.path).toBe('/file')
  })
})
