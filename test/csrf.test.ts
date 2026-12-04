import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from 'bun:test'
import { AsterFlow, Logger } from '../core/src/index'
import { Adapter, Runtime } from '../packages/adapter/src/index'
import { CookieSigner } from '../plugins/cookie/src/index'
import { AsterRequest, BodyTooLargeError, Request, createBunRequest, createExpressRequest, createFastifyRequest, createNodeRequest } from '../packages/request/src/index'
import { AsterResponse } from '../packages/response/src/index'
import { Method, RouteInspector, type AnyRouter, type MethodClass } from '../packages/router/src/index'
import { Plugin } from '../packages/plugin/src/index'
import {
  CSRF_FAILURE_CODES,
  CsrfError,
  csrfPlugin,
  DEFAULT_CSRF_CONFIG,
  type CsrfConfig,
  type CsrfSessionStore
} from '../plugins/csrf/src/index'
// Internals (not exported by the package).
import { CsrfFailures } from '../plugins/csrf/src/controllers/CsrfFailures'
import { CsrfFetchMetadata } from '../plugins/csrf/src/controllers/CsrfFetchMetadata'
import { CsrfGuard } from '../plugins/csrf/src/controllers/CsrfGuard'
import { CsrfOrigin } from '../plugins/csrf/src/controllers/CsrfOrigin'
import { CsrfRequest } from '../plugins/csrf/src/controllers/CsrfRequest'
import { CsrfResponse } from '../plugins/csrf/src/controllers/CsrfResponse'
import { CsrfSession } from '../plugins/csrf/src/controllers/CsrfSession'
import { CsrfSettings } from '../plugins/csrf/src/controllers/CsrfSettings'
import { CsrfTokens } from '../plugins/csrf/src/controllers/CsrfTokens'
import defaultExport from '../plugins/csrf/src/index'

const SECRET = 'a-primary-secret-with-at-least-32-bytes!'
const OLD_SECRET = 'an-older-secret-with-at-least-32-bytes!!'
const HOST = 'app.test'
const ORIGIN = `https://${HOST}`

type Handler = (args: { request: AsterRequest, response: AsterResponse }) => AsterResponse | Promise<AsterResponse>
type App = ReturnType<typeof makeApp>

const ALL = ['get', 'post', 'put', 'patch', 'delete'] as const
const route = (path: string, fn: Handler = ({ response }) => response.success({ ok: true }), configure?: (m: MethodClass) => MethodClass) => {
  const method = new Method({ path, methods: [...ALL] as never })
  return (configure ? configure(method as never) : method).handler(fn as never) as unknown as AnyRouter
}

function makeApp(config: Partial<CsrfConfig> = { secrets: SECRET }, routes: AnyRouter[] = [], session?: () => unknown) {
  const app = new AsterFlow({ driver: new Adapter({ runtime: Runtime.Node, listen: () => {} }) })
  if (session) {
    app.use(fakeSession(session))
  }
  app.use(csrfPlugin, config)
  for (const r of routes) app.controller(r)
  return app
}

// Fake plugin that publishes `request.session` (simulates `@asterflow/session`).
function fakeSession(session: () => unknown) {
  return Plugin.create({ name: 'fake-session' }).on('onRequest', ({ request }) => {
    const value = session()
    if (value !== undefined) Object.assign(request, { session: value })
  })
}

const listen = (app: App) => Reflect.apply(app.listen, app, [{}]) as Promise<void>

interface Call {
  method?: string
  headers?: Record<string, string>
  body?: unknown
  bodyThrows?: boolean
  /** Counts reads on the base (below the core's memoization). */
  onRead?: () => void
}

function makeRequest(app: App, path: string, { method = 'GET', headers = {}, body, bodyThrows, onRead }: Call = {}) {
  const all: Record<string, string> = { host: HOST, ...headers }
  const sized = body === undefined || 'content-length' in all ? all : { ...all, 'content-length': String(JSON.stringify(body)?.length ?? 0) }
  return new (app.classes.get(Request))({} as never, {
    getBody: () => {
      onRead?.()
      if (bodyThrows) throw new Error('boom')
      return body
    },
    getHeaders: () => sized,
    getMethod: () => method,
    getPathname: () => path
  })
}

async function call(app: App, path: string, init?: Call) {
  return await app.driver.dispatch(makeRequest(app, path, init) as never, (r) => r) as AsterResponse
}

const statusOf = (response: AsterResponse) => response.getOutgoing().status
const json = (response: AsterResponse) => JSON.parse(String(response.getOutgoing().body)) as Record<string, unknown>
/** `'ok'` on 200, otherwise the stable error code. */
const outcome = (response: AsterResponse) => statusOf(response) === 200 ? 'ok' : json(response).code
const setCookies = (response: AsterResponse) => response.getOutgoing().headers.getSetCookie()
const cookieValue = (line: string) => decodeURIComponent(line.split(';')[0]!.split('=').slice(1).join('='))

let logs: Record<'warn' | 'error' | 'debug', ReturnType<typeof spyOn>>
beforeAll(() => {
  logs = {
    warn: spyOn(Logger.prototype, 'warn').mockImplementation(() => {}),
    error: spyOn(Logger.prototype, 'error').mockImplementation(() => {}),
    debug: spyOn(Logger.prototype, 'debug').mockImplementation(() => {})
  }
})
afterAll(() => {
  for (const spy of Object.values(logs)) spy.mockRestore()
})

/** Double-submit app with `/form` (issues the token) and `/submit`. */
async function standard(config: Partial<CsrfConfig> = {}, extra: AnyRouter[] = []) {
  const app = makeApp({ secrets: SECRET, allowUnboundTokens: true, ...config }, [
    route('/form', async ({ request, response }) => {
      const first = await request.csrfToken()
      return response.success({ token: first, same: first === (await request.csrfToken()) })
    }),
    route('/submit'),
    ...extra
  ])
  await listen(app)
  return app
}

async function issue(app: App, headers: Record<string, string> = {}) {
  const response = await call(app, '/form', { headers })
  const line = setCookies(response)[0]
  const token = (json(response) as { token: string }).token
  return { response, line, token, cookie: line ? `__Host-csrf=${cookieValue(line)}` : '' }
}

const safeHeaders = (token: string, cookie: string, extra: Record<string, string> = {}) => ({
  cookie, 'x-csrf-token': token, origin: ORIGIN, 'sec-fetch-site': 'same-origin', ...extra
})

describe('plugin shape', () => {
  test('default export, mixins and route extension', () => {
    expect(defaultExport).toBe(csrfPlugin)
    expect(csrfPlugin.name).toBe('csrf')
    expect(csrfPlugin.mixins).toEqual([CsrfRequest, CsrfResponse])
    expect(RouteInspector.inspect(new Method({ path: '/a' }).csrf(false)).extensions.csrf).toBe(false)
    expect(RouteInspector.inspect(new Method({ path: '/a' }).csrf({ header: 'X-A' })).extensions.csrf).toEqual({ header: 'X-A' })
    expect(DEFAULT_CSRF_CONFIG.ignoredMethods).toEqual(['GET', 'HEAD', 'OPTIONS', 'TRACE'])
    expect(CSRF_FAILURE_CODES.TOKEN_MISSING).toBe('CSRF_TOKEN_MISSING')
  })
})

describe('configuration', () => {
  test('missing secrets reject listen()', async () => {
    await expect(listen(makeApp({}))).rejects.toMatchObject({ code: 'SECRET_MISSING', name: 'CsrfError' })
    await expect(listen(makeApp({ secrets: [] }))).rejects.toBeInstanceOf(CsrfError)
  })

  test('invalid options reject listen()', async () => {
    await expect(listen(makeApp({ secrets: SECRET, mode: 'nope' as never }))).rejects.toMatchObject({ code: 'INVALID_CONFIG' })
    await expect(listen(makeApp({ secrets: SECRET, tokenBytes: 8 }))).rejects.toMatchObject({ code: 'INVALID_CONFIG' })
    await expect(listen(makeApp({ secrets: SECRET, tokenBytes: 1.5 }))).rejects.toMatchObject({ code: 'INVALID_CONFIG' })
    await expect(listen(makeApp({ secrets: SECRET, cookie: { name: 'a b' } }))).rejects.toMatchObject({ code: 'INVALID_CONFIG' })
    await expect(listen(makeApp({ secrets: SECRET, trustedOrigins: ['not a url'] }))).rejects.toMatchObject({ code: 'INVALID_CONFIG' })
    await expect(listen(makeApp({ secrets: SECRET, trustedOrigins: ['file:///x'] }))).rejects.toMatchObject({ code: 'INVALID_CONFIG' })
    await expect(listen(makeApp({ secrets: SECRET, selfOrigin: 'nope' }))).rejects.toMatchObject({ code: 'INVALID_CONFIG' })
    await expect(listen(makeApp({ secrets: SECRET, maxBodyBytes: -1 }))).rejects.toMatchObject({ code: 'INVALID_CONFIG' })
    // `__Host-` without Secure violates the prefix (validated by CookieSerializer).
    await expect(listen(makeApp({ secrets: SECRET, cookie: { name: '__Host-x', secure: false } }))).rejects.toThrow()
  })

  test('security warnings at listen(): weak secret, unbound tokens, no __Host- prefix, no selfOrigin', async () => {
    const self = { selfOrigin: ORIGIN }
    logs.warn.mockClear()
    await listen(makeApp({ secrets: SECRET, sessionId: () => 's', ...self }))
    await listen(makeApp({ mode: 'synchronizer', session: () => new Map<string, unknown>(), ...self }))
    await listen(makeApp({ mode: 'synchronizer', session: () => new Map<string, unknown>(), originCheck: false }))
    expect(logs.warn).not.toHaveBeenCalled()
    await expect(listen(makeApp({ secrets: 'short', sessionId: () => 's', ...self }))).rejects.toMatchObject({ code: 'SECRET_TOO_SHORT' })
    expect(logs.warn).not.toHaveBeenCalled()
    await listen(makeApp({ secrets: 'short', allowWeakSecrets: true, sessionId: () => 's', ...self }))
    expect(logs.warn).toHaveBeenCalledTimes(1)
    logs.warn.mockClear()
    await listen(makeApp({ secrets: SECRET, ...self }))
    expect(String(logs.warn.mock.calls[0]?.[0])).toContain('not bound to a session')
    logs.warn.mockClear()
    await listen(makeApp({ secrets: SECRET, allowUnboundTokens: true, cookie: { secure: false }, ...self }))
    expect(logs.warn).toHaveBeenCalledTimes(1)
    expect(String(logs.warn.mock.calls[0]?.[0])).toContain('__Host-')
    logs.warn.mockClear()
    await listen(makeApp({ mode: 'synchronizer' }))
    expect(logs.warn.mock.calls.map(([message]: unknown[]) => String(message))).toEqual([
      expect.stringContaining('selfOrigin not set'),
      expect.stringContaining('synchronizer mode found no session')
    ])
  })

  test('resolved settings', () => {
    const s = CsrfSettings.resolve({ secrets: SECRET, header: 'X-Token', cookie: { secure: false } })
    expect(s.header).toBe('x-token')
    expect(s.cookieName).toBe('csrf')
    expect(s.cookieOptions).toMatchObject({ path: '/', sameSite: 'lax', secure: false, httpOnly: true })
    expect(s.sessionId({} as never)).toBeUndefined()
    expect(CsrfSettings.route(s, undefined)).toBe(s)
    const opts = { trustedOrigins: ['https://a.test:443'] }
    const policy = CsrfSettings.route(s, opts)
    expect(CsrfSettings.route(s, opts)).toBe(policy)
    expect([...policy.trusted.exact]).toEqual(['https://a.test'])
    expect(CsrfSettings.route(s, { header: 'Y' }).trusted).toBe(s.trusted)
    expect(CsrfSettings.resolve({ mode: 'synchronizer' }).signer).toBeUndefined()
    // An explicit `undefined` does not erase the default.
    expect(CsrfSettings.resolve({ secrets: SECRET, header: undefined }).header).toBe('x-csrf-token')
    expect(CsrfSettings.resolve({ secrets: SECRET, selfOrigin: ['https://a.test:443', 'http://b.test'] }).selfOrigins).toEqual(new Set(['https://a.test', 'http://b.test']))
  })
})

describe('double-submit tokens', () => {
  test('csrfToken() sets a hardened cookie, is idempotent and equals the cookie', async () => {
    const app = await standard()
    const { response, line, token } = await issue(app)
    expect(json(response)).toMatchObject({ same: true })
    expect(setCookies(response)).toHaveLength(1)
    expect(line).toStartWith('__Host-csrf=')
    expect(line).toContain('Path=/')
    expect(line).toContain('Secure')
    expect(line).toContain('HttpOnly')
    expect(line).toContain('SameSite=Lax')
    expect(cookieValue(line!)).toBe(token)
  })

  test('a valid cookie is reused (no new Set-Cookie)', async () => {
    const app = await standard()
    const first = await issue(app)
    const again = await issue(app, { cookie: first.cookie })
    expect(again.token).toBe(first.token)
    expect(again.line).toBeUndefined()
    // Invalid cookie: reissues.
    const bad = await issue(app, { cookie: '__Host-csrf=garbage' })
    expect(bad.token).not.toBe('garbage')
    expect(bad.line).toBeDefined()
  })

  test('matching cookie + header passes, the handler runs', async () => {
    const app = await standard()
    const { token, cookie } = await issue(app)
    const response = await call(app, '/submit', { method: 'POST', headers: safeHeaders(token, cookie) })
    expect(statusOf(response)).toBe(200)
  })

  test('missing, mismatched, tampered or foreign tokens are rejected', async () => {
    const app = await standard()
    const { token, cookie } = await issue(app)
    const post = async (headers: Record<string, string>) => json(await call(app, '/submit', { method: 'POST', headers })).code

    expect(await post({ origin: ORIGIN })).toBe('CSRF_TOKEN_MISSING')
    expect(await post({ origin: ORIGIN, cookie })).toBe('CSRF_TOKEN_MISSING')
    expect(await post({ origin: ORIGIN, 'x-csrf-token': token })).toBe('CSRF_TOKEN_MISSING')
    expect(await post({ origin: ORIGIN, 'x-csrf-token': token, cookie: '__Host-csrf=' })).toBe('CSRF_TOKEN_MISSING')
    expect(await post(safeHeaders(`${token}x`, cookie))).toBe('CSRF_TOKEN_INVALID')
    const tampered = `${token.slice(0, -2)}AA`
    expect(await post(safeHeaders(tampered, `__Host-csrf=${tampered}`))).toBe('CSRF_TOKEN_INVALID')

    const foreign = CsrfTokens.sign(new CookieSigner('another-secret-with-at-least-32-bytes!!'), '__Host-csrf', undefined)
    expect(await post(safeHeaders(foreign, `__Host-csrf=${foreign}`))).toBe('CSRF_TOKEN_INVALID')
    const response = await call(app, '/submit', { method: 'POST', headers: { origin: ORIGIN } })
    expect(statusOf(response)).toBe(403)
    expect(json(response)).toMatchObject({ error: 'FORBIDDEN' })
  })

  test('rotated secret is accepted and re-issued on csrfToken()', async () => {
    const old = CsrfTokens.sign(new CookieSigner(OLD_SECRET), '__Host-csrf', undefined)
    const app = await standard({ secrets: [SECRET, OLD_SECRET] })
    const ok = await call(app, '/submit', { method: 'POST', headers: safeHeaders(old, `__Host-csrf=${old}`) })
    expect(statusOf(ok)).toBe(200)
    const reissued = await issue(app, { cookie: `__Host-csrf=${old}` })
    expect(reissued.token).not.toBe(old)
    expect(reissued.line).toBeDefined()
    expect(cookieValue(reissued.line!)).toBe(reissued.token)
    // The new cookie is signed by the primary secret (no `rotated`).
    expect(CsrfTokens.verify(new CookieSigner(SECRET), '__Host-csrf', undefined, reissued.token)).toEqual({ rotated: false })
    expect(CsrfTokens.verify(new CookieSigner(OLD_SECRET), '__Host-csrf', undefined, reissued.token)).toBeUndefined()
  })

  test('csrfRotate() always issues a new signed cookie', async () => {
    const app = await standard({}, [route('/login', async ({ request, response }) => {
      const before = await request.csrfToken()
      const after = await request.csrfRotate()
      return response.success({ before, after, now: await request.csrfToken() })
    })])
    const { cookie } = await issue(app)
    const res = await call(app, '/login', { headers: { cookie } })
    const body = json(res) as { before: string, after: string, now: string }
    expect(body.after).not.toBe(body.before)
    expect(body.now).toBe(body.after)
    expect(cookieValue(setCookies(res)[0]!)).toBe(body.after)
  })

  test('tokens are bound to the session id', async () => {
    const app = await standard({ sessionId: (r) => r.getHeaders()['x-sid'] })
    const { token, cookie } = await issue(app, { 'x-sid': 'A' })
    const post = (sid: string) => call(app, '/submit', { method: 'POST', headers: safeHeaders(token, cookie, { 'x-sid': sid }) })
    expect(statusOf(await post('A'))).toBe(200)
    expect(json(await post('B')).code).toBe('CSRF_TOKEN_INVALID')
  })

  test('body field: urlencoded string, object and JSON; never multipart', async () => {
    const seen: unknown[] = []
    const app = await standard({}, [route('/echo', (async ({ request, response }: Parameters<Handler>[0]) => {
      seen.push(await request.getBody())
      return response.success({ ok: true })
    }) as never)])
    const { token, cookie } = await issue(app)
    const base = { cookie, origin: ORIGIN }
    const status = async (path: string, type: string, body: unknown) => statusOf(await call(app, path, { method: 'POST', headers: { ...base, 'content-type': type }, body }))

    expect(await status('/echo', 'application/x-www-form-urlencoded', `a=1&_csrf=${encodeURIComponent(token)}`)).toBe(200)
    expect(seen[0]).toBe(`a=1&_csrf=${encodeURIComponent(token)}`)
    expect(await status('/submit', 'application/x-www-form-urlencoded; charset=utf-8', { _csrf: token })).toBe(200)
    expect(await status('/submit', 'application/json', { _csrf: token })).toBe(200)
    expect(await status('/submit', 'application/vnd.api+json', { _csrf: token })).toBe(200)
    expect(await status('/submit', 'multipart/form-data; boundary=x', { _csrf: token })).toBe(403)
    expect(await status('/submit', 'text/plain', { _csrf: token })).toBe(403)
    expect(await status('/submit', 'application/json', null)).toBe(403)
    expect(await status('/submit', 'application/json', 'str')).toBe(403)
    expect(await status('/submit', 'application/json', { _csrf: 1 })).toBe(403)
    expect(await status('/submit', 'application/json', { _csrf: '' })).toBe(403)
    const thrown = await call(app, '/submit', { method: 'POST', headers: { ...base, 'content-type': 'application/json', 'content-length': '10' }, bodyThrows: true })
    expect(json(thrown).code).toBe('CSRF_TOKEN_MISSING')
  })

  test('the memoized getBody() is shared with earlier hooks and the handler (one read)', async () => {
    let token = ''
    let reads = 0
    const seen: unknown[] = []
    const ordered = new AsterFlow({ driver: new Adapter({ runtime: Runtime.Node, listen: () => {} }) })
      .use(Plugin.create({ name: 'pre-body' }).on('onRequest', async ({ request }) => {
        if (request.getMethod() === 'POST') seen.push(await request.getBody())
      }))
      .use(csrfPlugin, { secrets: SECRET })
    ordered.controller(route('/form', async ({ request, response }) => response.success({ token: await request.csrfToken() })))
    ordered.controller(route('/submit', (async ({ request, response }: Parameters<Handler>[0]) => {
      seen.push(await request.getBody())
      return response.success({ ok: true })
    }) as never))
    await listen(ordered)
    const issued = await call(ordered as never, '/form')
    token = (json(issued) as { token: string }).token
    const cookie = `__Host-csrf=${cookieValue(setCookies(issued)[0]!)}`
    const res = await call(ordered as never, '/submit', { method: 'POST', headers: { cookie, origin: ORIGIN, 'content-type': 'application/json' }, body: { _csrf: token }, onRead: () => reads++ })
    expect(statusOf(res)).toBe(200)
    expect(reads).toBe(1)
    expect(seen).toEqual([{ _csrf: token }, { _csrf: token }])
  })

  test('bodyField:false ignores the body', async () => {
    const app = await standard({ bodyField: false })
    const { token, cookie } = await issue(app)
    const res = await call(app, '/submit', { method: 'POST', headers: { cookie, origin: ORIGIN, 'content-type': 'application/json' }, body: { _csrf: token } })
    expect(json(res).code).toBe('CSRF_TOKEN_MISSING')
  })
})

describe('body limits and token shape', () => {
  /** Counts body reads to prove it is not read needlessly. */
  async function counting(config: Partial<CsrfConfig> = {}) {
    const app = await standard(config)
    const { token, cookie } = await issue(app)
    let reads = 0
    const post = async (headers: Record<string, string>, body: unknown = { _csrf: token }) => {
      const request = makeRequest(app, '/submit', { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers }, body, onRead: () => reads++ })
      const res = await app.driver.dispatch(request as never, (r) => r) as AsterResponse
      return outcome(res)
    }
    return { token, cookie, post, reads: () => reads }
  }

  test('without the cookie the body is never read', async () => {
    const ctx = await counting()
    expect(await ctx.post({})).toBe('CSRF_TOKEN_MISSING')
    expect(ctx.reads()).toBe(0)
    expect(await ctx.post({ cookie: ctx.cookie })).toBe('ok')
    expect(ctx.reads()).toBe(1)
  })

  test('maxBodyBytes: the body is read under the core limit (chunked included), else not inspected', async () => {
    const app = await standard({ maxBodyBytes: 300 })
    const { token, cookie } = await issue(app)
    const Ctor = app.classes.get(Request) as never
    const { Readable } = await import('node:stream')
    const send = async (payload: string, headers: Record<string, string> = {}) => {
      const raw = Object.assign(Readable.from([Buffer.from(payload)]), {
        method: 'POST', url: '/submit', socket: {},
        headers: { host: HOST, origin: ORIGIN, cookie, 'content-type': 'application/json', ...headers }
      })
      const request = createNodeRequest(raw as never, Ctor)
      const res = await app.driver.dispatch(request as never, (r) => r) as AsterResponse
      return { res, request }
    }
    const small = JSON.stringify({ _csrf: token })
    expect(small.length).toBeLessThanOrEqual(300)
    const big = JSON.stringify({ _csrf: token, pad: 'x'.repeat(400) })

    // Small chunked body (no Content-Length): read while counting bytes.
    const chunked = await send(small)
    expect(outcome(chunked.res)).toBe('ok')
    // The config limit applies only to the plugin's read.
    expect(chunked.request.limits?.maxBodyBytes).toBeUndefined()
    // Large chunked body and declared Content-Length above the limit: BodyTooLargeError → not inspected.
    for (const res of [(await send(big)).res, (await send(small, { 'content-length': '301' })).res]) {
      expect(json(res)).toMatchObject({ code: 'CSRF_TOKEN_MISSING', message: CsrfFailures.BODY_NOT_INSPECTED.message })
    }
    // The header still works for large bodies (the body is not even read).
    expect(outcome((await send(big, { 'x-csrf-token': token })).res)).toBe('ok')
  })

  test('maxBodyBytes never raises the app limit', async () => {
    const app = makeApp({ secrets: SECRET, allowUnboundTokens: true, maxBodyBytes: 10_000 }, [route('/form', async ({ request, response }) => response.success({ token: await request.csrfToken() })), route('/submit')])
    app.driver.limits = { ...app.driver.limits, maxBodyBytes: 20 }
    await listen(app)
    const { token, cookie } = await issue(app)
    const request = makeRequest(app, '/submit', { method: 'POST', headers: { origin: ORIGIN, cookie, 'content-type': 'application/json' }, body: { _csrf: token } })
    let limit: number | undefined
    const getBody = request.getBody.bind(request)
    request.getBody = () => {
      limit = request.limits?.maxBodyBytes
      return getBody()
    }
    await app.driver.dispatch(request as never, (r) => r)
    expect(limit).toBe(20)
    expect(request.limits?.maxBodyBytes).toBe(20)
  })

  test('request.locals carries the response and the issued token', async () => {
    let same = false
    let cached: string | undefined
    const app = await standard({}, [route('/locals', async ({ request, response }) => {
      same = request.locals.csrfResponse === response
      const token = await request.csrfToken()
      cached = request.locals.csrfToken?.token
      return response.success({ token })
    })])
    const res = await call(app, '/locals')
    expect(same).toBe(true)
    expect(cached).toBe((json(res) as { token: string }).token)
    expect(setCookies(res)).toHaveLength(1)
  })

  test('a body already streamed by someone else is not inspected', async () => {
    const app = await standard()
    const { token, cookie } = await issue(app)
    let reads = 0
    const request = makeRequest(app, '/submit', { method: 'POST', headers: { origin: ORIGIN, cookie, 'content-type': 'application/json' }, body: { _csrf: token }, onRead: () => reads++ })
    request.bodyState = 'streamed'
    const res = await app.driver.dispatch(request as never, (r) => r) as AsterResponse
    expect(json(res)).toMatchObject({ code: 'CSRF_TOKEN_MISSING', message: CsrfFailures.BODY_NOT_INSPECTED.message })
    expect(reads).toBe(0)
  })

  test('oversized or duplicated (joined) tokens are CSRF_TOKEN_MALFORMED', async () => {
    const ctx = await counting()
    expect(await ctx.post({ cookie: ctx.cookie, 'x-csrf-token': 'a'.repeat(513) })).toBe('CSRF_TOKEN_MALFORMED')
    expect(await ctx.post({ cookie: ctx.cookie, 'x-csrf-token': `${ctx.token}, ${ctx.token}` })).toBe('CSRF_TOKEN_MALFORMED')
    expect(await ctx.post({ cookie: ctx.cookie }, { _csrf: 'b'.repeat(600) })).toBe('CSRF_TOKEN_MALFORMED')
    expect(CsrfTokens.wellFormed('x'.repeat(CsrfTokens.MAX_LENGTH))).toBe(true)
  })
})

describe('adapters', () => {
  async function prepared() {
    const app = await standard()
    const { token, cookie } = await issue(app)
    const Ctor = app.classes.get(Request) as never
    const dispatch = async (request: unknown) => {
      const res = await app.driver.dispatch(request as never, (r) => r) as AsterResponse
      return outcome(res)
    }
    return { token, cookie, Ctor, dispatch }
  }

  // A repeated header arrives as an array (Node/Express/Fastify) and becomes `a, b`.
  const incoming = (token: string, cookie: string, extra: Record<string, unknown> = {}) => ({
    method: 'POST',
    url: '/submit',
    originalUrl: '/submit',
    socket: {},
    headers: { host: HOST, origin: ORIGIN, cookie, 'x-csrf-token': token, ...extra }
  })

  test('Node: header token passes; duplicated header is malformed', async () => {
    const { token, cookie, Ctor, dispatch } = await prepared()
    expect(await dispatch(createNodeRequest(incoming(token, cookie) as never, Ctor))).toBe('ok')
    expect(await dispatch(createNodeRequest(incoming(token, cookie, { 'x-csrf-token': [token, token] }) as never, Ctor))).toBe('CSRF_TOKEN_MALFORMED')
  })

  test('Node: urlencoded body read from the stream', async () => {
    const { token, cookie, Ctor, dispatch } = await prepared()
    const { Readable } = await import('node:stream')
    const payload = `_csrf=${encodeURIComponent(token)}`
    const raw = Object.assign(Readable.from([Buffer.from(payload)]), incoming('', cookie, {
      'content-type': 'application/x-www-form-urlencoded', 'content-length': String(payload.length)
    }))
    expect(await dispatch(createNodeRequest(raw as never, Ctor))).toBe('ok')
  })

  test('Express and Fastify: body pre-parsed by the framework; duplicated header', async () => {
    const { token, cookie, Ctor, dispatch } = await prepared()
    for (const create of [createExpressRequest, createFastifyRequest]) {
      const parsed = { ...incoming('', cookie, { 'content-type': 'application/json', 'content-length': '80' }), body: { _csrf: token }, routeOptions: {}, hostname: HOST }
      expect(await dispatch(create(parsed as never, Ctor))).toBe('ok')
      expect(await dispatch(create(incoming(token, cookie, { 'x-csrf-token': [token, token] }) as never, Ctor))).toBe('CSRF_TOKEN_MALFORMED')
    }
  })

  test('Bun: Web Request with header or JSON body', async () => {
    const { token, cookie, Ctor, dispatch } = await prepared()
    const headers = new Headers({ host: HOST, origin: ORIGIN, cookie })
    const viaHeader = new globalThis.Request(`https://${HOST}/submit`, { method: 'POST', headers: { ...Object.fromEntries(headers), 'x-csrf-token': token } })
    expect(await dispatch(createBunRequest(viaHeader, Ctor))).toBe('ok')
    const body = JSON.stringify({ _csrf: token })
    const viaBody = new globalThis.Request(`https://${HOST}/submit`, { method: 'POST', body, headers: { ...Object.fromEntries(headers), 'content-type': 'application/json', 'content-length': String(body.length) } })
    expect(await dispatch(createBunRequest(viaBody, Ctor))).toBe('ok')
    const joined = new globalThis.Request(`https://${HOST}/submit`, { method: 'POST', headers: { ...Object.fromEntries(headers), 'x-csrf-token': `${token}, ${token}` } })
    expect(await dispatch(createBunRequest(joined, Ctor))).toBe('CSRF_TOKEN_MALFORMED')
    // Lowercase method from the runtime: the core delivers it uppercased (PATCH is checked, get is safe).
    const patch = new globalThis.Request(`https://${HOST}/submit`, { method: 'patch', headers: Object.fromEntries(headers) })
    expect(await dispatch(createBunRequest(patch, Ctor))).toBe('CSRF_TOKEN_MISSING')
    expect(await dispatch(createNodeRequest({ ...incoming('', ''), method: 'get' } as never, Ctor))).toBe('ok')
  })
})

describe('Fetch Metadata and Origin', () => {
  test('Sec-Fetch-Site rules', async () => {
    const app = await standard({ trustedOrigins: ['https://admin.app.test', /^https:\/\/[a-z]+\.partner\.test$/g] })
    const { token, cookie } = await issue(app)
    const post = async (extra: Record<string, string>) => {
      const res = await call(app, '/submit', { method: 'POST', headers: safeHeaders(token, cookie, extra) })
      return outcome(res)
    }
    expect(await post({ 'sec-fetch-site': 'cross-site', origin: 'https://evil.test' })).toBe('CSRF_FETCH_SITE_REJECTED')
    expect(await post({ 'sec-fetch-site': 'same-site', origin: 'https://other.app.test' })).toBe('CSRF_FETCH_SITE_REJECTED')
    expect(await post({ 'sec-fetch-site': 'same-site', origin: 'https://admin.app.test' })).toBe('ok')
    // The RegExp has `/g`: repeated calls and calls with other subdomains must not
    // depend on `lastIndex` (the plugin recompiles without `g`/`y`).
    expect(await post({ 'sec-fetch-site': 'cross-site', origin: 'https://x.partner.test' })).toBe('ok')
    expect(await post({ 'sec-fetch-site': 'cross-site', origin: 'https://x.partner.test' })).toBe('ok')
    expect(await post({ 'sec-fetch-site': 'cross-site', origin: 'https://yz.partner.test' })).toBe('ok')
    // Stricter than the W3C: `same-site` only passes with an allowlisted `Origin`.
    expect(await post({ 'sec-fetch-site': 'same-site', origin: 'https://x.partner.test' })).toBe('ok')
    expect(await post({ 'sec-fetch-site': 'same-site', origin: 'null' })).toBe('CSRF_FETCH_SITE_REJECTED')
    // An unknown value follows the allowlist path.
    expect(await post({ 'sec-fetch-site': 'bogus', origin: 'https://admin.app.test' })).toBe('ok')
    expect(await post({ 'sec-fetch-site': 'bogus', origin: 'https://evil.test' })).toBe('CSRF_FETCH_SITE_REJECTED')
    expect(await post({ 'sec-fetch-site': 'none' })).toBe('ok')
    const noOrigin = await call(app, '/submit', { method: 'POST', headers: { cookie, 'x-csrf-token': token, 'sec-fetch-site': 'cross-site' } })
    expect(json(noOrigin).code).toBe('CSRF_FETCH_SITE_REJECTED')

    const off = await standard({ fetchMetadata: false, trustedOrigins: ['https://evil.test'] })
    const t2 = await issue(off)
    expect(statusOf(await call(off, '/submit', { method: 'POST', headers: safeHeaders(t2.token, t2.cookie, { 'sec-fetch-site': 'cross-site', origin: 'https://evil.test' }) }))).toBe(200)
  })

  test('Origin / Referer verification', async () => {
    const app = await standard({ trustedOrigins: ['https://partner.test:8443'] })
    const { token, cookie } = await issue(app)
    const post = async (extra: Record<string, string>, drop: string[] = []) => {
      const headers = safeHeaders(token, cookie, extra)
      for (const key of ['sec-fetch-site', ...drop]) delete headers[key as keyof typeof headers]
      const res = await call(app, '/submit', { method: 'POST', headers })
      return outcome(res)
    }
    expect(await post({ origin: 'https://evil.test' })).toBe('CSRF_ORIGIN_MISMATCH')
    expect(await post({ origin: 'null' })).toBe('CSRF_ORIGIN_MISMATCH')
    expect(await post({ origin: 'https://app.test.evil.test' })).toBe('CSRF_ORIGIN_MISMATCH')
    expect(await post({ origin: 'garbage' })).toBe('CSRF_ORIGIN_MISMATCH')
    expect(await post({ origin: 'https://partner.test:8443' })).toBe('ok')
    expect(await post({ origin: 'https://partner.test' })).toBe('CSRF_ORIGIN_MISMATCH')
    expect(await post({ origin: 'http://app.test:443' })).toBe('CSRF_ORIGIN_MISMATCH')
    expect(await post({ referer: `${ORIGIN}/page?x=1` }, ['origin'])).toBe('ok')
    expect(await post({ referer: `${ORIGIN}/deep/nested/path#frag` }, ['origin'])).toBe('ok')
    expect(await post({ referer: 'https://partner.test:8443/a/b' }, ['origin'])).toBe('ok')
    expect(await post({ referer: 'https://evil.test/' }, ['origin'])).toBe('CSRF_ORIGIN_MISMATCH')
    expect(await post({ referer: '::bad' }, ['origin'])).toBe('CSRF_ORIGIN_MISMATCH')
    expect(await post({}, ['origin'])).toBe('ok')
    expect(await post({ origin: '' })).toBe('ok')

    const strict = await standard({ originCheck: 'strict' })
    const s = await issue(strict)
    const res = await call(strict, '/submit', { method: 'POST', headers: { cookie: s.cookie, 'x-csrf-token': s.token } })
    expect(json(res).code).toBe('CSRF_ORIGIN_MISMATCH')

    const off = await standard({ originCheck: false })
    const o = await issue(off)
    expect(statusOf(await call(off, '/submit', { method: 'POST', headers: { cookie: o.cookie, 'x-csrf-token': o.token, origin: 'https://evil.test' } }))).toBe(200)
  })

  test('host comparison (fallback) and full origin with selfOrigin', () => {
    const req = (host?: string): Record<string, string> => (host === undefined ? {} : { host })
    expect(CsrfOrigin.isSelf('https://app.test', req('APP.test'))).toBe(true)
    expect(CsrfOrigin.isSelf('https://app.test', req('app.test:443'))).toBe(true)
    expect(CsrfOrigin.isSelf('https://app.test', req())).toBe(false)
    expect(CsrfOrigin.isSelf('https://app.test', req('a b'))).toBe(false)
    // The fallback ignores the scheme; with `selfOrigin` the scheme counts (RFC 6454).
    expect(CsrfOrigin.isSelf('http://app.test', req('app.test'))).toBe(true)
    expect(CsrfOrigin.isSelf('http://app.test', req('app.test'), new Set(['https://app.test']))).toBe(false)
    expect(CsrfOrigin.parse('nope')).toBeUndefined()
    expect(CsrfFetchMetadata.check(req(), CsrfOrigin.trusted())).toBeUndefined()
  })

  test('selfOrigin compares scheme + host + port and ignores Host', async () => {
    const app = await standard({ selfOrigin: ORIGIN })
    const { token, cookie } = await issue(app)
    const post = async (extra: Record<string, string>) => {
      const headers: Record<string, string> = { cookie, 'x-csrf-token': token, ...extra }
      const res = await call(app, '/submit', { method: 'POST', headers })
      return outcome(res)
    }
    expect(await post({ origin: ORIGIN })).toBe('ok')
    expect(await post({ origin: `http://${HOST}` })).toBe('CSRF_ORIGIN_MISMATCH')
    expect(await post({ origin: 'https://evil.test', host: 'evil.test' })).toBe('CSRF_ORIGIN_MISMATCH')
  })

  test('RegExp allowlist is anchored and stateless', () => {
    const trusted = CsrfOrigin.trusted([/https:\/\/example\.com/gy])
    expect(trusted.patterns[0]!.flags).not.toMatch(/[gy]/)
    expect(CsrfOrigin.isTrusted('https://example.com', trusted)).toBe(true)
    expect(CsrfOrigin.isTrusted('https://example.com', trusted)).toBe(true)
    expect(CsrfOrigin.isTrusted('https://example.com.attacker.net', trusted)).toBe(false)
    expect(CsrfOrigin.isTrusted('https://evil.test/https://example.com', trusted)).toBe(false)
  })
})

describe('routing', () => {
  test('safe methods are never checked; 404 stays 404', async () => {
    const app = await standard()
    expect(statusOf(await call(app, '/submit'))).toBe(200)
    expect(statusOf(await call(app, '/submit', { method: 'HEAD' }))).not.toBe(403)
    const missing = await call(app, '/nope', { method: 'POST' })
    expect(statusOf(missing)).toBe(404)
    expect(json(missing).code).toBe('ROUTE_NOT_FOUND')
  })

  test('.csrf(false) opts out; .csrf({...}) overrides', async () => {
    const app = await standard({}, [
      route('/webhook', undefined, (m) => m.csrf(false)),
      route('/custom', undefined, (m) => m.csrf({ header: 'X-Other' }))
    ])
    expect(statusOf(await call(app, '/webhook', { method: 'POST', headers: { origin: 'https://evil.test', 'sec-fetch-site': 'cross-site' } }))).toBe(200)
    const { token, cookie } = await issue(app)
    expect(statusOf(await call(app, '/custom', { method: 'POST', headers: { cookie, 'x-other': token, origin: ORIGIN } }))).toBe(200)
    expect(statusOf(await call(app, '/custom', { method: 'PUT', headers: { cookie, 'x-csrf-token': token, origin: ORIGIN } }))).toBe(403)
  })

  test('PATCH is protected', async () => {
    const app = await standard()
    const missing = await call(app, '/submit', { method: 'PATCH', headers: { origin: ORIGIN } })
    expect(statusOf(missing)).toBe(403)
    expect(json(missing).code).toBe('CSRF_TOKEN_MISSING')
    const { token, cookie } = await issue(app)
    expect(statusOf(await call(app, '/submit', { method: 'PATCH', headers: safeHeaders(token, cookie) }))).toBe(200)
  })

  test('custom ignored methods', async () => {
    const app = await standard({ ignoredMethods: ['get', 'delete'] })
    expect(statusOf(await call(app, '/submit', { method: 'DELETE' }))).toBe(200)
    expect(statusOf(await call(app, '/submit', { method: 'POST' }))).toBe(403)
  })
})

describe('synchronizer mode', () => {
  test('token lives in the session', async () => {
    const store = new Map<string, unknown>()
    let session: unknown = store
    const app = makeApp({ mode: 'synchronizer' }, [
      route('/form', async ({ request, response }) => response.success({ token: await request.csrfToken(), again: await request.csrfToken() })),
      route('/submit')
    ], () => session)
    await listen(app)
    const issued = json(await call(app, '/form')) as { token: string, again: string }
    expect(issued.again).toBe(issued.token)
    expect(store.get('_csrf')).toBe(issued.token)
    // Reuses the session token.
    expect((json(await call(app, '/form')) as { token: string }).token).toBe(issued.token)
    expect(setCookies(await call(app, '/form'))).toEqual([])

    const post = (headers: Record<string, string>) => call(app, '/submit', { method: 'POST', headers: { origin: ORIGIN, ...headers } })
    expect(statusOf(await post({ 'x-csrf-token': issued.token }))).toBe(200)
    expect(json(await post({ 'x-csrf-token': 'wrong' })).code).toBe('CSRF_TOKEN_INVALID')
    expect(json(await post({})).code).toBe('CSRF_TOKEN_MISSING')

    store.clear()
    expect(json(await post({ 'x-csrf-token': issued.token })).code).toBe('CSRF_TOKEN_MISSING')

    session = { get: 1 }
    const res = await post({ 'x-csrf-token': issued.token })
    expect(statusOf(res)).toBe(500)
    expect(json(res).code).toBe('CSRF_SESSION_MISSING')
    expect(logs.error).toHaveBeenCalled()
    const thrown = await call(app, '/form')
    expect(statusOf(thrown)).toBe(500)
  })

  test('csrfRotate() replaces the session token', async () => {
    const store = new Map<string, unknown>([['_csrf', 'old-token']])
    const app = makeApp({ mode: 'synchronizer' }, [route('/login', async ({ request, response }) => response.success({ token: await request.csrfRotate() }))], () => store)
    await listen(app)
    const { token } = json(await call(app, '/login')) as { token: string }
    expect(token).not.toBe('old-token')
    expect(store.get('_csrf')).toBe(token)
  })

  test('custom session resolver', async () => {
    const store: CsrfSessionStore = new Map<string, unknown>()
    const app = makeApp({ mode: 'synchronizer', session: () => store, sessionKey: 'k' }, [route('/form', async ({ request, response }) => response.success({ token: await request.csrfToken() }))])
    await listen(app)
    const { token } = json(await call(app, '/form')) as { token: string }
    expect(store.get('k')).toBe(token)
  })
})

describe('units', () => {
  test('CsrfTokens', () => {
    const token = CsrfTokens.generate()
    expect(token).toMatch(/^[\w-]{43}$/)
    expect(CsrfTokens.generate(16)).toHaveLength(22)
    expect(CsrfTokens.equal('a', 'ab')).toBe(false)
    expect(CsrfTokens.equal('ab', 'ab')).toBe(true)
    const signer = new CookieSigner(SECRET)
    expect(CsrfTokens.verify(signer, 'n', undefined, signer.sign('n', 'nodot'))).toBeUndefined()
    expect(CsrfTokens.verify(signer, 'n', 's', CsrfTokens.sign(signer, 'n', 's'))).toEqual({ rotated: false })
  })

  test('CsrfSession detection', async () => {
    expect(CsrfSession.isStore(new Map())).toBe(true)
    expect(CsrfSession.isStore(null)).toBe(false)
    expect(CsrfSession.isStore({ get() {} })).toBe(false)
    const request = (session?: unknown) => Object.assign(Object.create(AsterRequest.prototype), { session }) as AsterRequest
    expect(await CsrfSession.detect(request())).toBeUndefined()
    expect(await CsrfSession.detect(request(() => Promise.resolve('x')))).toBeUndefined()
    const store = Object.assign(new Map<string, unknown>(), { id: 'sid' })
    expect(await CsrfSession.detect(request(store))).toBe(store)
    expect(await CsrfSession.detect(request(async () => store))).toBe(store)
    expect(await CsrfSession.id(request(store))).toBe('sid')
    expect(await CsrfSession.id(request(Object.assign(new Map(), { id: 'sid', isPersistent: false })))).toBeUndefined()
    expect(CsrfSession.isInstalled({ session() {} })).toBe(true)
    expect(CsrfSession.isInstalled({})).toBe(false)
  })

  test('CsrfGuard.reject uses the standard error body', () => {
    const res = CsrfGuard.reject(new AsterResponse(), { status: 403, code: 'CSRF_TOKEN_INVALID', message: 'm' })
    expect(statusOf(res)).toBe(403)
    expect(res.body).toEqual({ error: 'FORBIDDEN', code: 'CSRF_TOKEN_INVALID', message: 'm' } as never)
  })

  test('csrfToken() outside an app or without a response throws', async () => {
    const proto = CsrfRequest.prototype as unknown as { csrfToken(this: object): Promise<string> }
    await expect(proto.csrfToken.call(Object.create(AsterRequest.prototype))).rejects.toBeInstanceOf(CsrfError)
    const app = await standard()
    const bare = makeRequest(app, '/x')
    await expect(bare.csrfToken()).rejects.toMatchObject({ code: 'STATE_MISSING' })
    await expect(bare.csrfRotate()).rejects.toMatchObject({ code: 'STATE_MISSING' })
    expect(Object.isFrozen(CsrfFailures.TOKEN_MISSING)).toBe(true)
  })

  test('requests from apps without the plugin are ignored by the hook', async () => {
    const app = await standard()
    // Direct hook call with a request from outside the app.
    const hook = csrfPlugin.hooks.onRequest[0]!.handler
    expect(await hook({ request: new AsterRequest({} as never, { getBody: () => 1, getHeaders: () => ({}), getMethod: () => 'POST', getPathname: () => '/' }) } as never)).toBeUndefined()
    expect(app).toBeDefined()
  })
})

describe('round-2 hardening', () => {
  /** POST counting body reads. */
  async function counted(app: App, headers: Record<string, string>, body: unknown) {
    let reads = 0
    const request = makeRequest(app, '/submit', { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers }, body, onRead: () => reads++ })
    const res = await app.driver.dispatch(request as never, (r) => r) as AsterResponse
    return { res, reads }
  }

  test('a forged cookie is rejected before the body is read', async () => {
    const app = await standard()
    const { token } = await issue(app)
    const { res, reads } = await counted(app, { cookie: '__Host-csrf=forged' }, { _csrf: token })
    expect(json(res).code).toBe('CSRF_TOKEN_INVALID')
    expect(reads).toBe(0)
  })

  test('synchronizer: no stored token means the body is never read', async () => {
    const app = makeApp({ mode: 'synchronizer' }, [route('/submit')], () => new Map<string, unknown>())
    await listen(app)
    const { res, reads } = await counted(app, {}, { _csrf: 'whatever' })
    expect(json(res).code).toBe('CSRF_TOKEN_MISSING')
    expect(reads).toBe(0)
  })

  test('an unread body says why (same stable code)', async () => {
    const app = await standard({ maxBodyBytes: 10 })
    const { token, cookie } = await issue(app)
    // The fake base applies no limit: simulates the core's `BodyTooLargeError`.
    const request = makeRequest(app, '/submit', { method: 'POST', headers: { origin: ORIGIN, cookie, 'content-type': 'application/json' }, body: { _csrf: token } })
    request.getBody = () => Promise.reject(new BodyTooLargeError(10))
    const res = await app.driver.dispatch(request as never, (r) => r) as AsterResponse
    expect(json(res)).toMatchObject({ code: 'CSRF_TOKEN_MISSING', message: CsrfFailures.BODY_NOT_INSPECTED.message })
    expect(CsrfFailures.BODY_NOT_INSPECTED.message).toContain('send the token in the header')
  })

  test('maxBodyBytes below the app limit: every adapter rejects with 403 (never 413) and restores the app limit', async () => {
    // Guards CsrfGuard.#read's premise: each adapter reads `maxBodyBytes` synchronously when `getBody()` starts.
    const app = await standard({ maxBodyBytes: 50 })
    app.driver.limits = { ...app.driver.limits, maxBodyBytes: 10_000 }
    const { token, cookie } = await issue(app)
    const Ctor = app.classes.get(Request) as never
    const { Readable } = await import('node:stream')
    const headers = { host: HOST, origin: ORIGIN, cookie, 'content-type': 'application/json' }
    const big = JSON.stringify({ _csrf: token, pad: 'x'.repeat(200) })
    const node = () => Object.assign(Readable.from([Buffer.from(big)]), { method: 'POST', url: '/submit', originalUrl: '/submit', socket: {}, routeOptions: {}, hostname: HOST, headers })
    const factories = [
      () => createNodeRequest(node() as never, Ctor),
      () => createExpressRequest(node() as never, Ctor),
      () => {
        const raw = node()
        return createFastifyRequest({ ...raw, raw } as never, Ctor)
      },
      () => createBunRequest(new globalThis.Request(`${ORIGIN}/submit`, {
        method: 'POST', headers,
        body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(big)); c.close() } })
      }), Ctor)
    ]
    for (const create of factories) {
      const request = create()
      request.limits = { maxBodyBytes: 10_000 }
      const res = await app.driver.dispatch(request as never, (r) => r) as AsterResponse
      expect(statusOf(res)).toBe(403)
      expect(json(res)).toMatchObject({ code: 'CSRF_TOKEN_MISSING', message: CsrfFailures.BODY_NOT_INSPECTED.message })
      expect(request.limits?.maxBodyBytes).toBe(10_000)
    }
  })

  test('a body pre-parsed by the framework is read through the core limit', async () => {
    const app = await standard({ maxBodyBytes: 10 })
    const { token, cookie } = await issue(app)
    const Ctor = app.classes.get(Request) as never
    for (const create of [createExpressRequest, createFastifyRequest]) {
      const parsed = {
        method: 'POST', url: '/submit', originalUrl: '/submit', socket: {}, routeOptions: {}, hostname: HOST,
        headers: { host: HOST, origin: ORIGIN, cookie, 'content-type': 'application/json' },
        body: { _csrf: token }
      }
      const res = await app.driver.dispatch(create(parsed as never, Ctor) as never, (r) => r) as AsterResponse
      expect(statusOf(res)).toBe(200)
      // Negative: the same pre-parsed body with a wrong token proves the body was inspected.
      const wrong = { ...parsed, body: { _csrf: 'wrong' } }
      const bad = await app.driver.dispatch(create(wrong as never, Ctor) as never, (r) => r) as AsterResponse
      expect(json(bad).code).toBe('CSRF_TOKEN_INVALID')
      // Content-Length above the limit: the core checks the declared value in both (body not inspected).
      const over = { ...parsed, headers: { ...parsed.headers, 'content-length': '5000' } }
      const big = await app.driver.dispatch(create(over as never, Ctor) as never, (r) => r) as AsterResponse
      expect(outcome(big)).toBe('CSRF_TOKEN_MISSING')
    }
  })

  test('a rejected request never runs the handler and sets no cookie', async () => {
    const handler = mock(({ response }: { response: AsterResponse }) => response.success({ ok: true }))
    const app = makeApp({ secrets: SECRET, allowUnboundTokens: true }, [route('/submit', handler as never)])
    await listen(app)
    const res = await call(app, '/submit', { method: 'POST', headers: { origin: ORIGIN } })
    expect(statusOf(res)).toBe(403)
    expect(handler).not.toHaveBeenCalled()
    expect(setCookies(res)).toEqual([])
  })

  test('mask: every csrfToken() differs, all of them (and the raw token) validate', async () => {
    for (const mode of ['double-submit', 'synchronizer'] as const) {
      const store = new Map<string, unknown>()
      const app = makeApp({ mode, secrets: SECRET, allowUnboundTokens: true, mask: true }, [
        route('/form', async ({ request, response }) => response.success({ a: await request.csrfToken(), b: await request.csrfToken(), r: await request.csrfRotate() })),
        route('/submit')
      ], () => store)
      await listen(app)
      const res = await call(app, '/form')
      const { a, b, r } = json(res) as Record<string, string>
      expect(a).not.toBe(b)
      const line = setCookies(res)[0]
      const cookie = line ? `__Host-csrf=${cookieValue(line)}` : ''
      const raw = mode === 'synchronizer' ? store.get('_csrf') as string : cookieValue(line!)
      expect(CsrfTokens.unmask(r!)).toBe(raw)
      const post = async (token: string) => statusOf(await call(app, '/submit', { method: 'POST', headers: safeHeaders(token, cookie) }))
      expect(await post(r!)).toBe(200)
      expect(await post(raw)).toBe(200)
      expect(await post(CsrfTokens.mask('other'))).toBe(403)
    }
    expect(CsrfTokens.unmask('a.b')).toBeUndefined()
    expect(CsrfTokens.unmask('ab')).toBeUndefined()
    expect(CsrfTokens.unmask('a')).toBeUndefined()
    expect(CsrfTokens.matches('x', 'x', false)).toBe(true)
  })

  test('the csrf Set-Cookie is not duplicated when one with the same name exists', async () => {
    const app = makeApp({ secrets: SECRET, allowUnboundTokens: true }, [
      route('/form', async ({ request, response }) => {
        const token = await request.csrfToken()
        return response.setCookie('__Host-csrf', 'mine', { secure: true, path: '/' }).success({ token })
      }),
      route('/submit')
    ])
    // `logs.warn` (beforeAll) already silences and captures the warnings: no local spy to restore.
    logs.warn.mockClear()
    await listen(app)
    const res = await call(app, '/form')
    const token = (json(res) as Record<string, string>).token!
    const warnings: string[] = logs.warn.mock.calls.map((args: unknown[]) => String(args[0]))
    expect(warnings.some((w) => w.includes('selfOrigin not set'))).toBe(true)
    const lines = setCookies(res)
    expect(lines.filter((l) => l.startsWith('__Host-csrf='))).toEqual([expect.stringContaining('mine')])
    expect(warnings.some((w) => w.includes('reserved for the csrf plugin'))).toBe(true)
    // Explicit desync: the returned token does not match the cookie the browser keeps.
    const post = await call(app, '/submit', { method: 'POST', headers: safeHeaders(token, '__Host-csrf=mine') })
    expect(json(post).code).toBe('CSRF_TOKEN_INVALID')
  })

  test('mask at the largest tokenBytes still fits MAX_LENGTH', async () => {
    const app = makeApp({ secrets: SECRET, allowUnboundTokens: true, mask: true, tokenBytes: CsrfTokens.MAX_BYTES }, [
      route('/form', async ({ request, response }) => response.success({ token: await request.csrfToken() })),
      route('/submit')
    ])
    await listen(app)
    const res = await call(app, '/form')
    const token = (json(res) as Record<string, string>).token!
    expect(token.length).toBeLessThanOrEqual(CsrfTokens.MAX_LENGTH)
    const cookie = `__Host-csrf=${cookieValue(setCookies(res)[0]!)}`
    expect(statusOf(await call(app, '/submit', { method: 'POST', headers: safeHeaders(token, cookie) }))).toBe(200)
    expect(() => CsrfSettings.resolve({ secrets: SECRET, tokenBytes: CsrfTokens.MAX_BYTES + 1 })).toThrow(CsrfError)
  })
})
