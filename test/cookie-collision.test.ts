import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { AsterFlow, Logger } from '../core/src/index'
import { Adapter, Runtime } from '../packages/adapter/src/index'
import { Request } from '../packages/request/src/index'
import type { AsterResponse } from '../packages/response/src/index'
import { Method } from '../packages/router/src/index'
import { CookieSigner, cookiePlugin } from '../plugins/cookie/src/index'
import { csrfPlugin } from '../plugins/csrf/src/index'
import { sessionPlugin } from '../plugins/session/src/index'

// cookie + session + csrf together: `secrets`/`cookie` must not collide in the flattened `plugins`.
const COOKIE_SECRET = 'cookie-plugin-secret-with-at-least-32-bytes'
const SESSION_SECRET = 'session-plugin-secret-with-at-least-32-byte'
const CSRF_SECRET = 'csrf-plugin-secret-with-at-least-32-bytes!!'

let warn: ReturnType<typeof spyOn>
beforeAll(() => { warn = spyOn(Logger.prototype, 'warn').mockImplementation(() => {}) })
afterAll(() => { warn.mockRestore() })

let seenPlugins: Record<string, unknown> = {}

function makeApp() {
  const app = new AsterFlow({ driver: new Adapter({ runtime: Runtime.Node, listen: () => {} }) })
    .use(cookiePlugin, { secrets: COOKIE_SECRET })
    .use(sessionPlugin, { secrets: SESSION_SECRET, cookieName: 'my.sid', cookie: { path: '/app' } })
    .use(csrfPlugin, { secrets: CSRF_SECRET, cookie: { name: 'my.csrf', path: '/' } })
  app.controller(new Method({ path: '/all' }).type('get').handler((async ({ request, response, plugins }: any) => {
    seenPlugins = plugins
    const session = await request.session()
    session.set('k', 1)
    response.signedCookie('signed', 'v')
    return response.success({ token: await request.csrfToken() })
  }) as never))
  return app
}

describe('cookie + session + csrf', () => {
  test('no collision warning and each plugin keeps its own config', async () => {
    const app = makeApp()
    warn.mockClear()
    await (Reflect.apply(app.listen, app, [{}]) as Promise<void>)
    const messages = warn.mock.calls.map((c: unknown[]) => String(c[0]))
    expect(messages.some((m: string) => m.includes('Plugin context key collision'))).toBe(false)

    expect(app.plugin(cookiePlugin)?.secrets).toBe(COOKIE_SECRET)
    expect(app.plugin(sessionPlugin)?.secrets).toBe(SESSION_SECRET)
    expect(app.plugin(sessionPlugin)?.cookie).toEqual({ path: '/app' })
    expect(app.plugin(csrfPlugin)?.secrets).toBe(CSRF_SECRET)
    expect(app.plugin(csrfPlugin)?.cookie).toEqual({ name: 'my.csrf', path: '/' })

    const raw = new globalThis.Request('http://local/all')
    const req = new (app.classes.get(Request))(raw as never, {
      getBody: () => undefined,
      getHeaders: () => ({}),
      getMethod: () => 'GET',
      getPathname: () => '/all'
    })
    const response = await app.driver.dispatch(req as never, (r) => r) as AsterResponse
    // `serialize()` is the flush point: csrf appends its cookie there.
    const lines = (Reflect.apply(Reflect.get(response, 'serialize') as () => { headers: Headers }, response, []).headers).getSetCookie()
    const value = (name: string) => lines.find((l) => l.startsWith(`${name}=`))?.split(';')[0]!.slice(name.length + 1)

    const signed = decodeURIComponent(value('signed')!)
    expect(new CookieSigner(COOKIE_SECRET).verify('signed', signed)).toBe('v')
    expect(new CookieSigner(CSRF_SECRET).verify('signed', signed)).toBeUndefined()

    expect(lines.some((l) => l.startsWith('my.sid=') && l.includes('Path=/app'))).toBe(true)
    const csrf = decodeURIComponent(value('my.csrf')!)
    expect(new CookieSigner(CSRF_SECRET).verify('my.csrf', csrf)).toBeDefined()
    expect(new CookieSigner(COOKIE_SECRET).verify('my.csrf', csrf)).toBeUndefined()

    // Plugins not flattened: config lives only in `app.plugin(plugin)`.
    expect(seenPlugins).not.toHaveProperty('secrets')
    expect(seenPlugins).not.toHaveProperty('cookie')
  })
})
