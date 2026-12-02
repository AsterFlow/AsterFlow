import { afterEach, describe, expect, test } from 'bun:test'
import { adapters, Runtime } from '@asterflow/adapter'
import { authPlugin, ApiKeyStrategy } from '@asterflow/auth'
import { cookiePlugin } from '@asterflow/cookie'
import { csrfPlugin } from '@asterflow/csrf'
import { jwtPlugin } from '@asterflow/jwt'
import type { AsterResponse } from '@asterflow/response'
import { type AnyRouter, Method, RouteInspector } from '@asterflow/router'
import { AsterFlow } from 'asterflow'
import { z } from 'zod'

const SECRET = 's'.repeat(64)
const ok = ({ response }: { response: AsterResponse }) => response.success({ secret: 1 })
const path = () => new Method({ path: '/x' })
const open: { close(): Promise<void> }[] = []

function create() {
  const app = new AsterFlow({ driver: adapters[Runtime.Node] })
  open.push(app)
  return app
}

afterEach(async () => { await Promise.all(open.splice(0).map((app) => app.close())) })

const routes: [string, AnyRouter, () => ReturnType<typeof create>][] = [
  ['auth', path().auth({ roles: ['admin'] }).handler(ok), () => create().use(authPlugin, { strategies: [new ApiKeyStrategy({ keys: { k: { id: 1 } } })] }) as never],
  ['jwt', path().jwt({ scopes: ['admin'] }).handler(ok), () => create().use(jwtPlugin, { secret: SECRET }) as never],
  ['cookie', path().cookies(z.object({ session: z.string() }), { signed: ['session'] }).handler(ok), () => create().use(cookiePlugin, { secrets: [SECRET] }) as never],
  ['csrf', path().csrf({ originCheck: 'strict' }).handler(ok), () => create().use(csrfPlugin, { secrets: SECRET }) as never]
]

describe.each(routes)('a route that uses the %s plugin', (name, route, registered) => {
  test('makes listen() reject when the plugin is not registered', async () => {
    const app = create()
    app.controller(route)
    await expect(app.listen({ port: 0 })).rejects.toThrow(new RegExp(`/x.*"${name}".*not registered`))
  })

  test('is refused after listen() too', async () => {
    const app = create()
    await app.listen({ port: 0 })
    expect(() => app.controller(route)).toThrow(new RegExp(`/x.*"${name}".*not registered`))
  })

  test('is accepted with the plugin', async () => {
    const app = registered()
    app.controller(route)
    await app.listen({ port: 0 })
  })
})

test('a route that opts out of csrf needs no plugin', () => {
  expect(RouteInspector.inspect(path().csrf(false)).extensions).toEqual({ csrf: false })
})

test('every route option adds its plugin once', () => {
  const route = path().auth().jwt().auth()
  expect(RouteInspector.inspect(route).extensions.requiredPlugins).toEqual(['auth', 'jwt'])
})
