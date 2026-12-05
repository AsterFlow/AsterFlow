/* eslint-disable @typescript-eslint/no-unused-vars -- values used only by tstyche */
import { AsterResponse, type ResponsePair, type Responders } from '@asterflow/response'
import { Method, Middleware, Router } from '@asterflow/router'
import type { AnyShortCircuit } from '../../../packages/router/src/types/middleware'
import type { RouteResponses } from 'asterflow'
import { describe, expect, test } from 'tstyche'

describe('body capture (status helpers)', () => {
  test('success keeps array literals as arrays (plain <D>, not const)', () => {
    const r = new AsterResponse().success([{ id: 1, name: 'Rex' }])
    expect(r.body).type.toBe<{ id: number, name: string }[] | undefined>()
    expect(r.getStatus()).type.toBe<200>()
  })

  test('every helper captures its body', () => {
    const r = new AsterResponse()
    expect(r.created({ id: 1 }).body).type.toBe<{ id: number } | undefined>()
    expect(r.badRequest({ e: 'x' }).body).type.toBe<{ e: string } | undefined>()
    expect(r.unauthorized({ e: 'x' }).body).type.toBe<{ e: string } | undefined>()
    expect(r.forbidden({ e: 'x' }).body).type.toBe<{ e: string } | undefined>()
    expect(r.notFound({ e: 'x' }).body).type.toBe<{ e: string } | undefined>()
    expect(r.validationError({ e: 'x' }).body).type.toBe<{ e: string } | undefined>()
    expect(r.tooManyRequests({ e: 'x' }).body).type.toBe<{ e: string } | undefined>()
    expect(r.internalServerError({ e: 'x' }).body).type.toBe<{ e: string } | undefined>()
    expect(r.serviceUnavailable({ e: 'x' }).body).type.toBe<{ e: string } | undefined>()
    expect(r.payloadTooLarge({ e: 'x' }).body).type.toBe<{ e: string } | undefined>()
    expect(r.notModified().body).type.toBe<null | undefined>()
    expect(r.status(418).send({ tea: true }).body).type.toBe<{ tea: boolean } | undefined>()
    expect(r.status(418).send({ tea: true }).getStatus()).type.toBe<418>()
    expect(r.json({ ok: true }).body).type.toBe<{ ok: boolean } | undefined>()
    expect(r.success({ a: 1 }).setHeader('X-A', 'b').body).type.toBe<{ a: number } | undefined>()
  })

  test('declared responders still constrain bodies', () => {
    type Custom = { 200: { ok: boolean }, 404: { error: string } }
    const r = new AsterResponse<Custom>()
    expect(r.success({ ok: true }).body).type.toBe<{ ok: boolean } | undefined>()
    // @ts-expect-error - 200 expects { ok: boolean }
    r.success({ id: 1 })
    // @ts-expect-error - 404 expects { error: string }
    r.notFound({ ok: true })
  })
})

describe('RouteResponses', () => {
  test('user example: 200 array of { id, name }', () => {
    const route = new Method({ path: '/pets' }).type(Method.GET).handler(({ response }) => response.success([{ id: 1, name: 'Rex' }]))
    expect<RouteResponses<typeof route>>().type.toBe<{ status: 200, body: { id: number, name: string }[] }>()
  })

  test('notFound + success keep status/body pairs', () => {
    const route = new Method({ path: '/pets/:id' }).type(Method.GET).handler(async ({ response }) => {
      if (Math.random() > 0.5) return response.notFound({ error: 'NO_PET' })
      return response.success({ id: 1, name: 'Rex' })
    })
    expect<RouteResponses<typeof route>>().type.toBe<
      { status: 404, body: { error: string } } | { status: 200, body: { id: number, name: string } }
    >()
  })

  test('middleware short-circuit responses are included', () => {
    const auth = new Middleware({
      name: 'auth',
      onRun({ request, response, next }) {
        if (!request) return response.unauthorized({ error: 'NO_TOKEN' })
        return next({ user: 1 })
      }
    })
    const route = new Method({ path: '/secure', use: [auth] }).handler(({ response, user }) => response.success({ user }))
    expect<RouteResponses<typeof route>>().type.toBe<
      { status: 200, body: { user: number } } | { status: 401, body: { error: string } }
    >()
  })

  test('several short-circuits in one middleware: every body exact', () => {
    const guard = new Middleware({
      name: 'guard',
      onRun({ request, response, next }) {
        if (!request) return response.unauthorized({ error: 'NO_TOKEN' })
        if (request.url) return response.forbidden({ reason: 'x' })
        return next({ user: 1 })
      }
    })
    const route = new Method({ path: '/guarded', use: [guard] }).handler(({ response }) => response.success(true))
    expect<RouteResponses<typeof route>>().type.toBe<
      { status: 200, body: boolean } | { status: 401, body: { error: string } } | { status: 403, body: { reason: string } }
    >()
  })

  test('middlewares with explicit generics add nothing undocumentable', () => {
    const auth = new Middleware<Responders, 'auth', { user: string }>({ name: 'auth', onRun: ({ next }) => next({ user: 'a' }) })
    const route = new Method({ path: '/x', use: [auth] }).handler(({ response }) => response.noContent())
    expect<RouteResponses<typeof route>>().type.toBe<{ status: 204, body: never }>()
  })

  test('Router children are typed', () => {
    const router = new Router({ path: '/admin' })
    const route = router.path('/stats').type(Method.GET).handler(({ response }) => response.success({ users: 1 }))
    expect<RouteResponses<typeof route>>().type.toBe<{ status: 200, body: { users: number } }>()
  })

  test('two bodies for the same status keep two pairs', () => {
    const route = new Method({ path: '/two' }).handler(({ response }) => Math.random() > 0.5 ? response.success({ a: 1 }) : response.success([1]))
    expect<RouteResponses<typeof route>>().type.toBe<{ status: 200, body: { a: number } } | { status: 200, body: number[] }>()
  })

  test('status().send() and json() with headers', () => {
    const sent = new Method({ path: '/s' }).handler(({ response }) => response.status(201).send({ id: 'x' }))
    expect<RouteResponses<typeof sent>>().type.toBe<{ status: 201, body: { id: string } }>()
    const json = new Method({ path: '/j' }).handler(({ response }) => response.status(200).json({ ok: true }).setHeader('X-A', 'b'))
    expect<RouteResponses<typeof json>>().type.toBe<{ status: 200, body: { ok: boolean } }>()
    // Without status() the type is `number` (status() also accepts a dynamic number): left to the extractor (default 200 at runtime).
    const bare = new Method({ path: '/b' }).handler(({ response }) => response.json({ ok: true }))
    expect<RouteResponses<typeof bare>>().type.toBe<never>()
  })

  test('undefined bodies are kept (not never)', () => {
    const route = new Method({ path: '/u' }).handler(({ response }) => response.success(undefined))
    expect<RouteResponses<typeof route>>().type.toBe<{ status: 200, body: undefined }>()
    const maybe = new Method({ path: '/m' }).handler(({ response }) => response.success(Math.random() > 0.5 ? 'a' : undefined))
    expect<RouteResponses<typeof maybe>>().type.toBe<{ status: 200, body: string | undefined }>()
  })

  test('declared responders document the declared body, not the literal', () => {
    type Custom = { 200: { ok: boolean } }
    expect<ResponsePair<ReturnType<AsterResponse<Custom>['success']>>>().type.toBe<{ status: 200, body: { ok: boolean } }>()
  })

  test('non-literal status is dropped (documented never)', () => {
    expect<ResponsePair<AsterResponse<Responders>>>().type.toBe<never>()
    expect<ResponsePair<AnyShortCircuit>>().type.toBe<never>()
  })
})

describe('Middleware generics', () => {
  test('4th explicit generic (Result) is still accepted', () => {
    type Denied = ReturnType<AsterResponse['unauthorized']>
    const auth = new Middleware<Responders, 'auth', { user: string }, ReturnType<typeof deny>>({
      name: 'auth',
      onRun: ({ response, next }) => Math.random() > 0.5 ? deny(response) : next({ user: 'a' })
    })
    function deny (response: AsterResponse) { return response.unauthorized({ error: 'NO' }) }
    const route = new Method({ path: '/x', use: [auth] }).handler(({ response }) => response.noContent())
    expect<RouteResponses<typeof route>>().type.toBe<{ status: 204, body: never } | { status: 401, body: { error: string } }>()
    expect<Denied>().type.not.toBe<never>()
  })

  test('declared responders constrain short-circuit bodies', () => {
    type Custom = { 200: { ok: boolean }, 401: { error: string } }
    new Middleware<Custom, 'a', { u: number }>({
      name: 'a',
      // @ts-expect-error - 401 expects { error: string }
      onRun: ({ response }) => response.unauthorized({ error: 1 })
    })
    new Middleware<Custom, 'b', { u: number }>({
      name: 'b',
      // @ts-expect-error - 418 is not a declared status
      onRun: ({ response }) => response.status(418).send(null)
    })
  })
})
