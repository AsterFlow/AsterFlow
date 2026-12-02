import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { AsterFlow, Logger } from '../core/src/index'
import { Adapter, Runtime } from '../packages/adapter/src/index'
import { Request } from '../packages/request/src/index'
import type { AsterResponse } from '../packages/response/src/index'
import { Method, type MethodHandler, type OptionsProps } from '../packages/router/src/index'
import { csrfPlugin, type CsrfConfig } from '../plugins/csrf/src/index'
import { MemoryStore, sessionPlugin, type SessionConfig } from '../plugins/session/src/index'

const ORIGIN = 'https://app.test'
const SESSION_SECRET = 'a-session-secret-with-at-least-32-bytes!'
const CSRF_SECRET = 'a-csrf-secret-with-at-least-32-bytes!!!!'

type Handler = MethodHandler<OptionsProps<{ readonly path: string }>>
type AnySession = { set(key: string, value: unknown): unknown }

let logs: Record<'warn' | 'error' | 'debug', ReturnType<typeof spyOn>>
beforeAll(() => {
  const silence = (level: 'warn' | 'error' | 'debug') => spyOn(Logger.prototype, level).mockImplementation(() => {})
  logs = { warn: silence('warn'), error: silence('error'), debug: silence('debug') }
})
afterAll(() => {
  for (const spy of Object.values(logs)) spy.mockRestore()
})

const routes: Record<string, Handler> = {
  '/form': async ({ request, response }) => response.success({ token: await request.csrfToken() }),
  '/visit': async ({ request, response }) => {
    ;(await request.session() as unknown as AnySession).set('seen', 1)
    return response.success({ token: await request.csrfToken() })
  },
  '/login': async ({ request, response }) => {
    const session = (await request.session()).regenerate()
    ;(session as unknown as AnySession).set('user', 'alice')
    return response.success({ token: await request.csrfRotate() })
  },
  '/login-then-token': async ({ request, response }) => {
    const before = await request.csrfToken()
    const session = (await request.session()).regenerate()
    ;(session as unknown as AnySession).set('user', 'alice')
    return response.success({ before, token: await request.csrfToken() })
  }
}

async function start(csrf: Partial<CsrfConfig>, session: Partial<SessionConfig> = {}) {
  const app = new AsterFlow({ driver: new Adapter({ runtime: Runtime.Node, listen: () => {} }) })
    .use(sessionPlugin, { secrets: SESSION_SECRET, store: new MemoryStore({ cleanupInterval: 0 }), cookie: { secure: true }, ...session })
    .use(csrfPlugin, { selfOrigin: ORIGIN, secrets: CSRF_SECRET, ...csrf })
  for (const [path, handler] of Object.entries(routes)) app.controller(new Method({ path }).handler(handler))
  app.controller(new Method({ path: '/submit', methods: ['post'] }).handler(({ response }) => response.success({ ok: true })))
  await (Reflect.apply(app.listen, app, [{}]) as Promise<void>)

  /** Browser with its own cookie jar. */
  return () => {
    const jar = new Map<string, string>()
    const send = async (method: string, path: string, headers: Record<string, string>) => {
      const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ')
      const request = new (app.classes.get(Request))({} as never, {
        getBody: () => undefined,
        getHeaders: () => ({ host: 'app.test', ...headers, ...(cookie ? { cookie } : {}) }),
        getMethod: () => method,
        getPathname: () => path
      })
      const response = await app.driver.dispatch(request as never, (value) => value) as AsterResponse
      for (const line of response.getOutgoing().headers.getSetCookie()) {
        const [pair] = line.split(';')
        const at = pair!.indexOf('=')
        if (/Max-Age=0/i.test(line)) jar.delete(pair!.slice(0, at))
        else jar.set(pair!.slice(0, at), pair!.slice(at + 1))
      }
      return { status: response.getStatus(), body: response.body as unknown as Record<string, string> }
    }
    return {
      jar,
      get: async (path: string) => (await send('GET', path, {})).body,
      submit: async (token: string) => {
        const { status, body } = await send('POST', '/submit', { origin: ORIGIN, 'x-csrf-token': token })
        return status === 200 ? 'ok' : body.code
      }
    }
  }
}

describe('synchronizer mode with @asterflow/session', () => {
  test('works without a session resolver and survives a login', async () => {
    const browser = (await start({ mode: 'synchronizer', secrets: undefined }))()
    const { token } = await browser.get('/form')
    expect(await browser.submit(token!)).toBe('ok')
    expect(await browser.submit('wrong')).toBe('CSRF_TOKEN_INVALID')
    expect((await browser.get('/form')).token).toBe(token)
    const after = (await browser.get('/login')).token!
    expect(after).not.toBe(token)
    expect(await browser.submit(after)).toBe('ok')
    expect(await browser.submit(token!)).toBe('CSRF_TOKEN_INVALID')
    expect([...browser.jar.keys()]).toEqual(['sid'])
  })

  test('a visitor without a session is refused', async () => {
    const browser = (await start({ mode: 'synchronizer', secrets: undefined }))()
    expect(await browser.submit('anything')).toBe('CSRF_TOKEN_MISSING')
  })
})

describe('double-submit mode with @asterflow/session', () => {
  test('tokens are bound to the session without configuration and without a warning', async () => {
    logs.warn.mockClear()
    const open = await start({})
    expect(logs.warn.mock.calls.filter(([message]: unknown[]) => String(message).includes('CSRF'))).toEqual([])
    const [attacker, victim] = [open(), open()]
    const planted = (await attacker.get('/visit')).token!
    const own = (await victim.get('/visit')).token!
    expect(await victim.submit(own)).toBe('ok')
    victim.jar.set('__Host-csrf', attacker.jar.get('__Host-csrf')!)
    expect(await victim.submit(planted)).toBe('CSRF_TOKEN_INVALID')
  })

  test('the token of csrfRotate() at login works on the next request', async () => {
    const open = await start({})
    for (const first of ['/form', '/visit', undefined]) {
      const browser = open()
      if (first) await browser.get(first)
      const { token } = await browser.get('/login')
      expect(await browser.submit(token!)).toBe('ok')
      expect((await browser.get('/form')).token).toBe(token)
    }
  })

  test('csrfToken() follows a regenerate() made in the same request', async () => {
    const browser = (await start({}))()
    await browser.get('/visit')
    const { before, token } = await browser.get('/login-then-token')
    expect(token).not.toBe(before)
    expect(await browser.submit(token!)).toBe('ok')
  })

  test('an anonymous visitor whose session is not saved can still submit', async () => {
    const browser = (await start({}))()
    const { token } = await browser.get('/form')
    expect(browser.jar.has('sid')).toBe(false)
    expect(await browser.submit(token!)).toBe('ok')
  })

  test('saveUninitialized binds the first token too', async () => {
    const open = await start({}, { saveUninitialized: true })
    const [attacker, victim] = [open(), open()]
    const { token } = await attacker.get('/form')
    expect(await attacker.submit(token!)).toBe('ok')
    await victim.get('/form')
    victim.jar.set('__Host-csrf', attacker.jar.get('__Host-csrf')!)
    expect(await victim.submit(token!)).toBe('CSRF_TOKEN_INVALID')
  })

  test('csrfRotate({ sessionId }) serves a resolver that reads the incoming request', async () => {
    let current = 'old'
    const app = new AsterFlow({ driver: new Adapter({ runtime: Runtime.Node, listen: () => {} }) })
      .use(csrfPlugin, { selfOrigin: ORIGIN, secrets: CSRF_SECRET, sessionId: async () => current })
      .controller(new Method({ path: '/login' }).handler(async ({ request, response }) => {
        const token = await request.csrfRotate({ sessionId: 'new' })
        return response.success({ token, again: await request.csrfToken() })
      }))
      .controller(new Method({ path: '/submit', methods: ['post'] }).handler(({ response }) => response.success({ ok: true })))
    await (Reflect.apply(app.listen, app, [{}]) as Promise<void>)
    const send = async (method: string, path: string, headers: Record<string, string>) => {
      const request = new (app.classes.get(Request))({} as never, { getBody: () => undefined, getHeaders: () => ({ host: 'app.test', origin: ORIGIN, ...headers }), getMethod: () => method, getPathname: () => path })
      return await app.driver.dispatch(request as never, (value) => value) as AsterResponse
    }
    const login = await send('GET', '/login', {})
    const { token, again } = login.body as unknown as { token: string, again: string }
    expect(again).toBe(token)
    const headers = { cookie: login.getOutgoing().headers.getSetCookie()[0]!.split(';')[0]!, 'x-csrf-token': token }
    expect((await send('POST', '/submit', headers)).getStatus()).toBe(403)
    current = 'new'
    expect((await send('POST', '/submit', headers)).getStatus()).toBe(200)
  })
})
