import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { AsterFlow, Logger } from '../core/src/index'
import { Adapter, Runtime } from '../packages/adapter/src/index'
import { Request } from '../packages/request/src/index'
import { AsterResponse } from '../packages/response/src/index'
import { Method } from '../packages/router/src/index'
import { compressionPlugin } from '../plugins/compression/src/index'
import { corsPlugin } from '../plugins/cors/src/index'
import { helmetPlugin } from '../plugins/helmet/src/index'
import { httpProxyPlugin } from '../plugins/http-proxy/src/index'
import { multipartPlugin } from '../plugins/multipart/src/index'
import { rateLimitPlugin } from '../plugins/rate-limit/src/index'
import { staticPlugin } from '../plugins/static/src/index'
import { websocketPlugin } from '../plugins/websocket/src/index'
import { tempDir } from './helpers/temp-dir'

const root = tempDir('asterflow-plugin-options-')
writeFileSync(path.join(root, 'index.html'), '<h1>home</h1>')
writeFileSync(path.join(root, 'a.txt'), 'plain')
writeFileSync(path.join(root, 'a.txt.br'), 'br')
writeFileSync(path.join(root, 'a.txt.gz'), 'gz')

const create = () => new AsterFlow({ driver: new Adapter({ runtime: Runtime.Node, listen: () => {} }) })
type App = Pick<ReturnType<typeof create>, 'classes' | 'driver' | 'listen'>

async function get(app: App, pathname: string, headers: Record<string, string> = {}): Promise<Response> {
  const request = new (app.classes.get(Request))({} as never, { getBody: () => undefined, getHeaders: () => headers, getMethod: () => 'GET', getPathname: () => pathname })
  const response = await app.driver.dispatch(request, (sent: AsterResponse) => sent)
  if (!response) throw new Error(`no response for ${pathname}`)
  return response.toResponse()
}
const start = async (app: App) => { await Reflect.apply(app.listen, app, [{}]) }

let warn: ReturnType<typeof spyOn<Logger, 'warn'>>
beforeEach(() => { warn = spyOn(Logger.prototype, 'warn').mockImplementation(() => {}) })
afterEach(() => { warn.mockRestore() })

describe('an option set to undefined keeps its default', () => {
  test('static', async () => {
    const app = create().use(staticPlugin, { root, index: undefined, etag: undefined, acceptRanges: undefined, cacheControl: undefined, lastModified: undefined, maxAge: undefined })
    await start(app)
    const response = await get(app, '/')
    expect(response.status).toBe(200)
    for (const name of ['etag', 'accept-ranges', 'cache-control', 'last-modified']) expect(response.headers.has(name)).toBe(true)
  })

  test('cors, rate-limit and compression', async () => {
    const app = create()
      .use(corsPlugin, { credentials: undefined, origin: undefined, methods: undefined })
      .use(rateLimitPlugin, { limit: undefined, window: undefined, message: undefined })
      .use(compressionPlugin, { threshold: undefined, encodings: undefined })
    app.controller(new Method({ path: '/x' }).handler(({ response }) => response.success({ ok: true })))
    await start(app)
    const response = await get(app, '/x', { origin: 'https://a.test' })
    expect(response.headers.get('access-control-allow-origin')).toBe('*')
    expect(response.headers.get('ratelimit-policy')).toContain('q=60;w=60')
  })

  test('a helmet route override keeps the app value', async () => {
    const app = create().use(helmetPlugin, { xFrameOptions: { action: 'deny' }, strictTransportSecurity: false, referrerPolicy: undefined })
    app.controller(new Method({ path: '/x' })
      .helmet({ xFrameOptions: undefined, strictTransportSecurity: undefined, contentSecurityPolicy: undefined })
      .handler(({ response }) => response.success({ ok: true })))
    await start(app)
    const { headers } = await get(app, '/x')
    expect(headers.get('x-frame-options')).toBe('DENY')
    expect(headers.has('strict-transport-security')).toBe(false)
    expect(headers.get('referrer-policy')).toBe('no-referrer')
    expect(headers.has('content-security-policy')).toBe(true)
  })
})

describe('plugin contexts', () => {
  test('stay out of the handler plugins object, without collisions, and are read with app.plugin()', async () => {
    const app = create()
      .use(corsPlugin, { maxAge: 600 })
      .use(staticPlugin, { root, prefix: '/assets', maxAge: 3600 })
      .use(helmetPlugin)
      .use(rateLimitPlugin, { limit: 7, keyGenerator: () => 'client' })
      .use(compressionPlugin)
      .use(multipartPlugin, { limits: { files: 3 } })
      .use(websocketPlugin, { maxPayload: 99 })
      .use(httpProxyPlugin, { defaults: { timeout: 5 } })
    let keys: string[] | undefined
    app.controller(new Method({ path: '/x' }).handler((args) => {
      keys = Object.keys((args as unknown as { plugins: object }).plugins)
      return args.response.success({ ok: true })
    }))
    await start(app)
    await get(app, '/x')
    expect(keys).toEqual([])
    expect(warn.mock.calls).toEqual([])
    expect(app.plugin(corsPlugin)?.maxAge).toBe(600)
    expect(app.plugin(staticPlugin)?.maxAge).toBe(3600)
    expect(app.plugin(rateLimitPlugin)?.rateLimiter.global.limit).toBe(7)
    expect(app.plugin(multipartPlugin)?.limits?.files).toBe(3)
    expect(app.plugin(websocketPlugin)?.maxPayload).toBe(99)
    expect(app.plugin(httpProxyPlugin)?.defaults?.timeout).toBe(5)
  })
})

describe('Accept-Encoding', () => {
  test('static picks the coding the client prefers, like compression', async () => {
    const app = create().use(staticPlugin, { root, precompressed: true })
    await start(app)
    const encoding = async (header: string) => (await get(app, '/a.txt', { 'accept-encoding': header })).headers.get('content-encoding')
    expect(await encoding('br;q=0.1, gzip;q=1')).toBe('gzip')
    expect(await encoding('x-gzip')).toBe('gzip')
    expect(await encoding('gzip, br')).toBe('br')
    expect(await encoding('br;q=2')).toBeNull()
    expect(await encoding('br;q=0.5, identity')).toBeNull()
  })
})
