// Independent TS2589 validation: a single idiomatic chain with all the real plugins
// mixing .use()/.controller()/.middleware(); inferred types must stay exact.
import { AsterFlow } from 'asterflow'
import { corsPlugin } from '@asterflow/cors'
import { helmetPlugin } from '@asterflow/helmet'
import { rateLimitPlugin } from '@asterflow/rate-limit'
import { compressionPlugin } from '@asterflow/compression'
import { websocketPlugin } from '@asterflow/websocket'
import { multipartPlugin } from '@asterflow/multipart'
import { staticPlugin } from '@asterflow/static'
import { httpProxyPlugin } from '@asterflow/http-proxy'
import { cookiePlugin } from '@asterflow/cookie'
import { sessionPlugin } from '@asterflow/session'
import { jwtPlugin, type JWT, type JWTPayload } from '@asterflow/jwt'
import { openapiPlugin, type OpenApiService } from '@asterflow/openapi'
import { csrfPlugin } from '@asterflow/csrf'
import { fsRoutingPlugin } from '@asterflow/fs'
import { Method } from '@asterflow/router'
import type { Reminist } from 'reminist'
import { describe, expect, test } from 'tstyche'

type ContextOf<App> = App extends { reminist: Reminist<infer Context, any> } ? Context : never

const a = new Method({ path: '/a', methods: ['get'] }).handler(({ response }) => response.success({ a: 1 }))
const b = new Method({ path: '/b/:id', methods: ['post'] }).handler(({ response, url }) => response.success({ id: url.getParams().id }))
const c = new Method({ path: '/me' }).jwt().handler(({ request, response }) => {
  expect(request.jwt).type.toBe<JWTPayload>()
  return response.success({ ok: true })
})
const d = new Method({ path: '/d', methods: ['get'] }).handler(({ response }) => response.success({ d: 'x' }))
const e = new Method({ path: '/e', methods: ['get'] }).handler(({ response }) => response.success({ e: 'x' }))

describe('real plugins in one idiomatic chain', () => {
  test('14 plugins + controllers + middleware compile and keep exact types', () => {
    const app = new AsterFlow()
      .use(cookiePlugin, { secrets: 's' })
      .use(sessionPlugin, {})
      .use(jwtPlugin, { secret: 'x'.repeat(32) })
      .controller(a)
      .use(corsPlugin, { origin: ['https://a.test'], credentials: true })
      .use(helmetPlugin)
      .use(rateLimitPlugin, { limit: 10, window: 1_000 })
      .controller(b)
      .use(compressionPlugin, { encodings: ['br'], threshold: 0 })
      .use(websocketPlugin, { maxPayload: 1024 })
      .use(multipartPlugin)
      .use(staticPlugin, { root: '.' })
      .controller(c)
      .use(httpProxyPlugin, { routes: { '/api': 'http://127.0.0.1:4000' } })
      .use(openapiPlugin, { info: { title: 'T' } })
      .use(csrfPlugin, { secrets: 's' })
      .use(fsRoutingPlugin)
      .middleware({ basePath: '/m', controllers: [d, e] })
      .controller(a)

    expect(app.jwt).type.toBe<JWT>()
    expect(app.openapi).type.toBe<OpenApiService>()
    type Ctx = ContextOf<typeof app>
    expect<keyof Ctx>().type.not.toBe<any>()
    expect<Ctx>().type.toHaveProperty('/a')
    expect<Ctx>().type.toHaveProperty('/b/:id')
    expect<Ctx>().type.toHaveProperty('/me')
  })
})
