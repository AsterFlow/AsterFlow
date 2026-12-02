import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, spyOn, test } from 'bun:test'
import { AsterFlow, Logger } from '../core/src/index'
import { Adapter, Runtime, type AnyAdapter } from '../packages/adapter/src/index'
import { Plugin } from '../packages/plugin/src/index'
import { Request } from '../packages/request/src/index'
import type { AsterResponse } from '../packages/response/src/index'
import { Method, type AnyRouter, type MethodHandler, type OptionsProps } from '../packages/router/src/index'
import { CookieError, CookieSigner, cookiePlugin } from '../plugins/cookie/src/index'
import defaultExport, {
  DEFAULT_SESSION_CONFIG,
  MemoryStore,
  Session,
  SessionError,
  SessionIdGenerator,
  sessionPlugin,
  type SessionConfig,
  type SessionRecord,
  type SessionSetOptions,
  type SessionStore
} from '../plugins/session/src/index'
import { SessionManager } from '../plugins/session/src/controllers/SessionManager'
import { SessionRequest } from '../plugins/session/src/controllers/SessionRequest'

declare module '../plugins/session/src/types/session' {
  interface SessionData {
    n?: number
  }
}

const SECRET = 'a-primary-secret-with-at-least-32-bytes!'
const OLD_SECRET = 'an-older-secret-with-at-least-32-bytes!!'
const NOW = Date.UTC(2029, 5, 1)

type Handler = MethodHandler<OptionsProps<{ readonly path: string }>>

/** Spy store over a MemoryStore. */
class SpyStore implements SessionStore {
  readonly inner = new MemoryStore({ cleanupInterval: 0 })
  readonly calls: string[] = []
  failGet = false
  failSet = false
  failDestroy = false
  failTouch = false
  get(id: string) {
    this.calls.push(`get:${id}`)
    if (this.failGet) return Promise.reject(new Error('get failed'))
    return this.inner.get(id)
  }
  set(id: string, record: SessionRecord, ttl: number, options: SessionSetOptions) {
    this.calls.push(`set:${id}:${ttl}`)
    if (this.failSet) return Promise.reject(new Error('set failed'))
    return this.inner.set(id, record, ttl, options)
  }
  touch(id: string, record: SessionRecord, ttl: number) {
    this.calls.push(`touch:${id}:${ttl}`)
    if (this.failTouch) return Promise.reject(new Error('touch failed'))
    return this.inner.touch(id, record, ttl)
  }
  destroy(id: string) {
    this.calls.push(`destroy:${id}`)
    if (this.failDestroy) return Promise.reject(new Error('destroy failed'))
    return this.inner.destroy(id)
  }
}

const route = (path: string, fn: Handler) => new Method({ path }).handler(fn)

const apps: { close(): Promise<void> }[] = []
function track<A extends { close(): Promise<void> }>(app: A): A {
  apps.push(app)
  return app
}

function makeApp(config: SessionConfig & Pick<Required<SessionConfig>, 'secrets'>, ...routes: AnyRouter[]) {
  const app = track(new AsterFlow({ driver: new Adapter({ runtime: Runtime.Bun, listen: () => {} }) }).use(sessionPlugin, config))
  for (const r of routes) app.controller(r)
  return app
}
type App = ReturnType<typeof makeApp>
// Generic: accepts apps of any runtime and keeps `listen` typed (no cast).
const listen = <A extends Pick<App, 'listen'> | { listen: AsterFlow['listen'] }>(app: A) => Reflect.apply(app.listen, app, [{}])

async function call(app: App, path: string, cookie?: string) {
  const raw = new globalThis.Request(`http://local${path}`, cookie === undefined ? {} : { headers: { cookie } })
  const request = new (app.classes.get(Request))<Runtime.Bun>(raw, {
    getBody: () => undefined,
    getHeaders: () => Object.fromEntries(raw.headers) as Record<string, string>,
    getMethod: () => raw.method,
    getPathname: () => new URL(raw.url).pathname
  })
  const response = (await app.driver.dispatch(request, (r) => r)) as AsterResponse
  const out = response.toResponse()
  return { status: out.status, cookies: out.headers.getSetCookie(), body: await out.text() }
}

const pair = (line: string | undefined) => line!.split(';')[0]!
const idOf = (line: string | undefined) => decodeURIComponent(pair(line).split('=')[1]!).split('.')[0]!

let logs: Record<'warn' | 'error', ReturnType<typeof spyOn>>
beforeAll(() => {
  logs = {
    warn: spyOn(Logger.prototype, 'warn').mockImplementation(() => {}),
    error: spyOn(Logger.prototype, 'error').mockImplementation(() => {})
  }
})
afterAll(() => {
  for (const spy of Object.values(logs)) spy.mockRestore()
})
afterEach(async () => {
  setSystemTime()
  // Fecha todos os apps (onClose -> store.close()).
  await Promise.all(apps.splice(0).map((app) => app.close()))
})

const counter: Handler = async ({ request, response }) => {
  const s = await request.session()
  const n = (s.get('n') ?? 0) + 1
  s.set('n', n)
  return response.success({ n })
}
const reader: Handler = async ({ request, response }) => {
  const s = await request.session()
  return response.success({ n: s.get('n') ?? null })
}

describe('plugin shape and config', () => {
  test('exports', () => {
    expect(defaultExport).toBe(sessionPlugin)
    expect(sessionPlugin.name).toBe('session')
    expect(sessionPlugin.mixins).toEqual([SessionRequest])
    expect(DEFAULT_SESSION_CONFIG.cookieName).toBe('sid')
    expect(Object.isFrozen(DEFAULT_SESSION_CONFIG)).toBe(true)
  })

  test('missing secrets rejects listen()', async () => {
    for (const secrets of [undefined, '', []]) {
      const error = await listen(makeApp({ secrets: secrets as unknown as string })).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(SessionError)
      expect((error as SessionError).code).toBe('SECRET_MISSING')
      expect((error as SessionError).name).toBe('SessionError')
    }
    expect(() => SessionManager.resolve()).toThrow(SessionError)
  })

  test('invalid options', () => {
    const bad: SessionConfig[] = [
      { secrets: SECRET, idleTimeout: 0 },
      { secrets: SECRET, idleTimeout: 1.5 },
      { secrets: SECRET, idleTimeout: 10 ** 9 },
      { secrets: SECRET, absoluteTimeout: 10 },
      { secrets: SECRET, absoluteTimeout: -1 }
    ]
    for (const config of bad) {
      try {
        SessionManager.resolve(config)
        throw new Error('expected')
      } catch (e) {
        expect((e as SessionError).code).toBe('INVALID_OPTION')
      }
    }
    expect(() => SessionManager.resolve({ secrets: SECRET, store: {} as never })).toThrow(expect.objectContaining({ code: 'INVALID_OPTION', message: 'Invalid store: missing `get()`, `set()`, `touch()`, `destroy()`' }))
    expect(() => SessionManager.resolve({ secrets: SECRET, cookie: { sameSite: 'none' } })).toThrow(CookieError)
    expect(() => SessionManager.resolve({ secrets: SECRET, cookieName: '__Host-sid' })).toThrow(CookieError)
    expect(() => SessionManager.resolve({ secrets: SECRET, cookieName: 'bad name' })).toThrow(CookieError)
    const ok = SessionManager.resolve({ secrets: [SECRET], absoluteTimeout: 0, cookieName: '__Host-sid', cookie: { secure: true, httpOnly: undefined } })
    expect(ok.absoluteTimeout).toBe(0)
    expect(ok.cookie.httpOnly).toBe(true)
    expect(ok.store).toBeInstanceOf(MemoryStore)
    expect(ok.validateId).toBe(SessionIdGenerator.isValid)
    ;(ok.store as MemoryStore).close()
    const custom = SessionManager.resolve({ secrets: SECRET, store: new SpyStore(), generateId: () => 'custom' })
    expect(custom.validateId).toBe(SessionIdGenerator.isToken)
  })

  test('weak secret, memory store and insecure cookie warnings; onClose closes the store', async () => {
    logs.warn.mockClear()
    await expect(listen(makeApp({ secrets: 'short' }))).rejects.toMatchObject({ code: 'SECRET_TOO_SHORT' })
    const app = makeApp({ secrets: 'short', allowWeakSecrets: true })
    await listen(app)
    const messages = (logs.warn.mock.calls as unknown[][]).map((c) => String(c[0]))
    expect(messages).toContain('allowWeakSecrets accepted a short session secret: never use it in production')
    expect(messages.some((m) => m.includes('in-memory'))).toBe(true)
    expect(messages.some((m) => m.includes('not Secure'))).toBe(true)

    logs.warn.mockClear()
    const store = new MemoryStore({ cleanupInterval: 0 })
    const closing = spyOn(store, 'close')
    const app2 = makeApp({ secrets: SECRET, store, cookie: { secure: true } })
    await listen(app2)
    expect(logs.warn).not.toHaveBeenCalled()
    await app2.close()
    expect(closing).toHaveBeenCalledTimes(1)
    // App without the plugin installed: close is a no-op.
    await SessionManager.close({})
  })

  test('session() without the plugin state rejects', async () => {
    const fake = Object.create(null) as object
    const error = await SessionManager.session(Object.assign(Object.create(fake) as object, { getHeaders: () => ({}), locals: {} }) as unknown as Parameters<typeof SessionManager.session>[0]).catch((e: unknown) => e)
    expect((error as SessionError).code).toBe('STATE_MISSING')
    expect(SessionManager.of({})).toBeUndefined()
  })
})

describe('integration', () => {
  test('lazy: no session() means no store calls and no cookie', async () => {
    const store = new SpyStore()
    const app = makeApp({ secrets: SECRET, store }, route('/plain', ({ response }) => response.success({})))
    await listen(app)
    const res = await call(app, '/plain', 'sid=whatever')
    expect(res.cookies).toEqual([])
    expect(store.calls).toEqual([])
  })

  test('new session is saved with the signed cookie, then round-trips', async () => {
    const store = new SpyStore()
    const app = makeApp({ secrets: SECRET, store }, route('/inc', counter), route('/read', reader))
    await listen(app)
    const first = await call(app, '/inc')
    const line = first.cookies[0]!
    expect(line).toMatch(/^sid=[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}; Max-Age=1800; Path=\/; HttpOnly; SameSite=Lax$/)
    const id = idOf(line)
    expect(SessionIdGenerator.isValid(id)).toBe(true)
    expect(store.calls).toEqual([`set:${id}:1800`])

    store.calls.length = 0
    const second = await call(app, '/read', pair(line))
    expect(JSON.parse(second.body)).toEqual({ n: 1 })
    expect(second.cookies).toEqual([])
    expect(store.calls).toEqual([`get:${id}`])

    const third = await call(app, '/inc', pair(line))
    expect(JSON.parse(third.body)).toEqual({ n: 2 })
    expect(idOf(third.cookies[0])).toBe(id)
  })

  test('Set-Cookie line is emitted verbatim, once, next to a handler cookie of the same name', async () => {
    setSystemTime(NOW)
    const app = makeApp({ secrets: SECRET }, route('/both', async ({ request, response }) => {
      ;(await request.session()).set('n', 1)
      return response.setCookie('sid', 'handler').success({})
    }))
    await listen(app)
    const { cookies } = await call(app, '/both')
    expect(cookies).toHaveLength(2)
    expect(cookies).toContain('sid=handler')
    const line = cookies.find((c) => c !== 'sid=handler')!
    const id = idOf(line)
    const value = new CookieSigner([SECRET]).sign('sid', id)
    expect(line).toBe(`sid=${encodeURIComponent(value)}; Max-Age=1800; Path=/; HttpOnly; SameSite=Lax`)
  })

  test('standalone fallback: session line is appended after a handler appendCookie, in order', async () => {
    setSystemTime(NOW)
    const app = makeApp({ secrets: SECRET }, route('/append', async ({ request, response }) => {
      ;(await request.session()).set('n', 1)
      return response.appendCookie('x=1').success({})
    }))
    await listen(app)
    const { cookies } = await call(app, '/append')
    const value = new CookieSigner([SECRET]).sign('sid', idOf(cookies[1]!))
    expect(cookies).toEqual(['x=1', `sid=${encodeURIComponent(value)}; Max-Age=1800; Path=/; HttpOnly; SameSite=Lax`])
  })

  test('read-only new session: nothing unless saveUninitialized', async () => {
    const store = new SpyStore()
    const app = makeApp({ secrets: SECRET, store }, route('/read', reader))
    await listen(app)
    expect((await call(app, '/read')).cookies).toEqual([])
    expect(store.calls).toEqual([])

    const store2 = new SpyStore()
    const app2 = makeApp({ secrets: SECRET, store: store2, saveUninitialized: true }, route('/read', reader))
    await listen(app2)
    expect((await call(app2, '/read')).cookies).toHaveLength(1)
    expect(store2.calls[0]).toStartWith('set:')
  })

  test('tampered, unknown, empty and malformed IDs are never adopted', async () => {
    const store = new SpyStore()
    const app = makeApp({ secrets: SECRET, store }, route('/inc', counter))
    await listen(app)
    const signer = new CookieSigner(SECRET)
    const forged = 'A'.repeat(43)
    for (const cookie of [`sid=${forged}.${'x'.repeat(43)}`, `sid=${signer.sign('sid', forged)}`, `sid=${signer.sign('sid', '')}`, `sid=${signer.sign('sid', 'short')}`]) {
      store.calls.length = 0
      const res = await call(app, '/inc', cookie)
      expect(JSON.parse(res.body)).toEqual({ n: 1 })
      const id = idOf(res.cookies[0])
      expect(id).not.toBe(forged)
      expect(store.calls.some((c) => c.startsWith(`set:${forged}`))).toBe(false)
      expect(store.calls.at(-1)).toBe(`set:${id}:1800`)
    }
    // Only a validly signed, well-formed ID reaches the store.
    store.calls.length = 0
    await call(app, '/inc', `sid=${signer.sign('sid', 'short')}`)
    expect(store.calls.filter((c) => c.startsWith('get:'))).toEqual([])
  })

  test('duplicate cookie names: the first one wins, deterministically', async () => {
    const store = new SpyStore()
    const app = makeApp({ secrets: SECRET, store }, route('/inc', counter), route('/read', reader))
    await listen(app)
    const line = (await call(app, '/inc')).cookies[0]!
    const id = idOf(line)
    const valid = await call(app, '/read', `${pair(line)}; sid=garbage`)
    expect(JSON.parse(valid.body)).toEqual({ n: 1 })
    const invalid = await call(app, '/read', `sid=garbage; ${pair(line)}`)
    expect(JSON.parse(invalid.body)).toEqual({ n: null })
    expect(invalid.cookies[0]).toStartWith('sid=; Max-Age=0')
    expect(await store.inner.get(id)).toBeDefined()
  })

  test('custom generateId uses the token validator', async () => {
    const store = new SpyStore()
    let next = 0
    const app = makeApp({ secrets: SECRET, store, generateId: () => `custom-${++next}` }, route('/inc', counter))
    await listen(app)
    const line = (await call(app, '/inc')).cookies[0]!
    expect(idOf(line)).toBe('custom-1')
    expect(JSON.parse((await call(app, '/inc', pair(line))).body)).toEqual({ n: 2 })
    store.calls.length = 0
    await call(app, '/inc', `sid=${new CookieSigner(SECRET).sign('sid', 'x'.repeat(300))}`)
    expect(store.calls.filter((c) => c.startsWith('get:'))).toEqual([])
  })

  test('stale cookie is cleared when nothing is saved', async () => {
    const store = new SpyStore()
    const app = makeApp({ secrets: SECRET, store }, route('/read', reader))
    await listen(app)
    const res = await call(app, '/read', `sid=${new CookieSigner(SECRET).sign('sid', 'B'.repeat(43))}`)
    expect(res.cookies).toEqual(['sid=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax'])
  })

  test('rotated secret re-emits with the primary key and touches', async () => {
    const store = new SpyStore()
    const old = makeApp({ secrets: OLD_SECRET, store }, route('/inc', counter))
    await listen(old)
    const line = (await call(old, '/inc')).cookies[0]!
    const app = makeApp({ secrets: [SECRET, OLD_SECRET], store }, route('/read', reader))
    await listen(app)
    store.calls.length = 0
    const res = await call(app, '/read', pair(line))
    expect(idOf(res.cookies[0])).toBe(idOf(line))
    expect(pair(res.cookies[0])).toBe(`sid=${new CookieSigner(SECRET).sign('sid', idOf(line))}`)
    expect(store.calls[1]).toStartWith('touch:')
  })

  test('rolling touches and re-sends on read; touch() does too', async () => {
    const store = new SpyStore()
    const app = makeApp({ secrets: SECRET, store, rolling: true }, route('/inc', counter), route('/read', reader))
    await listen(app)
    const line = (await call(app, '/inc')).cookies[0]!
    store.calls.length = 0
    const res = await call(app, '/read', pair(line))
    expect(res.cookies).toHaveLength(1)
    expect(store.calls[1]).toBe(`touch:${idOf(line)}:1800`)

    const plain = makeApp({ secrets: SECRET, store }, route('/touch', async ({ request, response }) => {
      ;(await request.session()).touch()
      return response.success({})
    }))
    await listen(plain)
    expect((await call(plain, '/touch', pair(line))).cookies).toHaveLength(1)
    // A new session is not touched (it is not in the store).
    expect((await call(plain, '/touch')).cookies).toEqual([])
  })

  test('idle timeout counts reads: throttled touch after half the window', async () => {
    setSystemTime(NOW)
    const store = new SpyStore()
    const app = makeApp({ secrets: SECRET, store }, route('/inc', counter), route('/read', reader))
    await listen(app)
    const line = (await call(app, '/inc')).cookies[0]!
    const id = idOf(line)

    setSystemTime(NOW + 600 * 1000)
    store.calls.length = 0
    expect((await call(app, '/read', pair(line))).cookies).toEqual([])
    expect(store.calls).toEqual([`get:${id}`])

    setSystemTime(NOW + 1000 * 1000)
    store.calls.length = 0
    const touched = await call(app, '/read', pair(line))
    expect(touched.cookies[0]).toContain('Max-Age=1800')
    expect(store.calls).toEqual([`get:${id}`, `touch:${id}:1800`])

    // Active by reading only: still valid more than 1800 s after the last write.
    setSystemTime(NOW + 2500 * 1000)
    expect(JSON.parse((await call(app, '/read', pair(line))).body)).toEqual({ n: 1 })
  })

  test('idle throttle does not touch when the absolute deadline caps the TTL', async () => {
    setSystemTime(NOW)
    const store = new SpyStore()
    const app = makeApp({ secrets: SECRET, store, absoluteTimeout: 3600 }, route('/inc', counter), route('/read', reader))
    await listen(app)
    const line = (await call(app, '/inc')).cookies[0]!
    const id = idOf(line)

    // Metade da janela: toca (expiresAt = NOW + 2800 s).
    setSystemTime(NOW + 1000 * 1000)
    store.calls.length = 0
    expect((await call(app, '/read', pair(line))).cookies[0]).toContain('Max-Age=1800')
    expect(store.calls).toEqual([`get:${id}`, `touch:${id}:1800`])

    // Near the absolute deadline the TTL is capped by it and barely advances, so there is no touch.
    for (const at of [2000, 2100, 2500]) {
      setSystemTime(NOW + at * 1000)
      store.calls.length = 0
      const res = await call(app, '/read', pair(line))
      expect(JSON.parse(res.body)).toEqual({ n: 1 })
      expect(res.cookies).toEqual([])
      expect(store.calls).toEqual([`get:${id}`])
    }
  })

  test('5xx after regenerate clears the dead cookie', async () => {
    const store = new SpyStore()
    const app = makeApp({ secrets: SECRET, store }, route('/inc', counter), route('/fail-login', async ({ request }) => {
      ;(await request.session()).regenerate()
      throw new Error('login failed')
    }))
    await listen(app)
    const line = (await call(app, '/inc')).cookies[0]!
    store.calls.length = 0
    const res = await call(app, '/fail-login', pair(line))
    expect(res.status).toBe(500)
    expect(res.cookies).toHaveLength(1)
    expect(res.cookies[0]).toContain('Max-Age=0')
    expect(store.calls).toEqual([`get:${idOf(line)}`, `destroy:${idOf(line)}`])
    // Documented fail-safe: the session ended and the old cookie is no longer accepted.
    const after = (await call(app, '/inc', pair(line))).cookies[0]!
    expect(idOf(after)).not.toBe(idOf(line))
  })

  test('idle expiry is the TTL of the store: the next request starts another session', async () => {
    setSystemTime(NOW)
    const store = new SpyStore()
    const app = makeApp({ secrets: SECRET, store }, route('/inc', counter))
    await listen(app)
    const line = (await call(app, '/inc')).cookies[0]!
    setSystemTime(NOW + 1801 * 1000)
    const id = idOf(line)
    store.calls.length = 0
    const res = await call(app, '/inc', pair(line))
    expect(JSON.parse(res.body)).toEqual({ n: 1 })
    expect(idOf(res.cookies[0])).not.toBe(id)
  })

  test('absolute timeout caps rolling and Max-Age', async () => {
    setSystemTime(NOW)
    const store = new SpyStore()
    const app = makeApp({ secrets: SECRET, store, rolling: true, idleTimeout: 100, absoluteTimeout: 150 }, route('/inc', counter), route('/read', reader))
    await listen(app)
    const line = (await call(app, '/inc')).cookies[0]!
    setSystemTime(NOW + 90 * 1000)
    const res = await call(app, '/read', pair(line))
    expect(res.cookies[0]).toContain('Max-Age=60')
    setSystemTime(NOW + 149_500)
    expect((await call(app, '/read', pair(line))).cookies[0]).toContain('Max-Age=1')
    setSystemTime(NOW + 151 * 1000)
    const expired = await call(app, '/read', pair(line))
    expect(JSON.parse(expired.body)).toEqual({ n: null })
  })

  test('regenerate and destroy', async () => {
    const store = new SpyStore()
    const app = makeApp(
      { secrets: SECRET, store },
      route('/inc', counter),
      route('/login', async ({ request, response }) => {
        const s = await request.session()
        s.regenerate()
        return response.success({ ...s.data })
      }),
      route('/reset', async ({ request, response }) => {
        const s = await request.session()
        s.regenerate({ keep: false })
        return response.success(s.toJSON())
      }),
      route('/logout', async ({ request, response }) => {
        const s = await request.session()
        s.destroy()
        s.destroy()
        let code = ''
        try {
          s.set('n', 1)
        } catch (e) {
          code = (e as SessionError).code
        }
        return response.success({ code })
      }),
      route('/both', async ({ request, response }) => {
        const s = await request.session()
        s.regenerate()
        s.destroy()
        return response.success({})
      })
    )
    await listen(app)
    const line = (await call(app, '/inc')).cookies[0]!
    const id = idOf(line)
    store.calls.length = 0
    const login = await call(app, '/login', pair(line))
    expect(JSON.parse(login.body)).toEqual({ n: 1 })
    const newId = idOf(login.cookies[0])
    expect(newId).not.toBe(id)
    expect(store.calls).toEqual([`get:${id}`, `destroy:${id}`, `set:${newId}:1800`])

    const reset = await call(app, '/reset', pair(login.cookies[0]))
    expect(JSON.parse(reset.body)).toEqual({})

    // Regenerating a new session destroys nothing.
    store.calls.length = 0
    await call(app, '/login')
    expect(store.calls.filter((c) => c.startsWith('destroy'))).toEqual([])

    const resetLine = reset.cookies[0]!
    const logout = await call(app, '/logout', pair(resetLine))
    expect(JSON.parse(logout.body)).toEqual({ code: 'DESTROYED' })
    expect(logout.cookies[0]).toStartWith('sid=; Max-Age=0')
    expect(await store.inner.get(idOf(resetLine))).toBeUndefined()

    // Sem cookie do cliente: nada a limpar.
    expect((await call(app, '/logout')).cookies).toEqual([])

    const again = (await call(app, '/inc')).cookies[0]!
    store.calls.length = 0
    const both = await call(app, '/both', pair(again))
    expect(both.cookies[0]).toContain('Max-Age=0')
    expect(store.calls.filter((c) => c.startsWith('destroy'))).toEqual([`destroy:${idOf(again)}`])
  })

  test('regenerate keeps the absolute window unless resetAbsolute', async () => {
    setSystemTime(NOW)
    const store = new SpyStore()
    const regen = (resetAbsolute: boolean): Handler => async ({ request, response }) => {
      const s = await request.session()
      s.regenerate({ resetAbsolute })
      return response.success({ createdAt: s.createdAt })
    }
    const app = makeApp({ secrets: SECRET, store }, route('/inc', counter), route('/keep', regen(false)), route('/reset', regen(true)))
    await listen(app)
    const line = (await call(app, '/inc')).cookies[0]!
    setSystemTime(NOW + 1000)
    const kept = await call(app, '/keep', pair(line))
    expect(JSON.parse(kept.body)).toEqual({ createdAt: NOW })
    const reset = await call(app, '/reset', pair(kept.cookies[0]))
    expect(JSON.parse(reset.body)).toEqual({ createdAt: NOW + 1000 })
  })

  test('5xx skips saving unless saveOnError; 404 still saves; concurrent calls share one load', async () => {
    const boomRoute = route('/boom', async ({ request }) => {
      const [a, b] = await Promise.all([request.session(), request.session()])
      expect(a).toBe(b)
      a.set('n', 1)
      throw new Error('handler failed')
    })
    const store = new SpyStore()
    const app = makeApp({ secrets: SECRET, store }, boomRoute)
    app.use(
      Plugin.create({ name: 'touch404' }).on('onRequest', async ({ request }) => {
        if (request.getPathname() === '/missing') (await request.session()).set('n', 9)
      })
    )
    await listen(app)
    const boom = await call(app, '/boom')
    expect(boom.status).toBe(500)
    expect(boom.cookies).toEqual([])
    expect(store.calls).toEqual([])
    const missing = await call(app, '/missing')
    expect(missing.status).toBe(404)
    expect(missing.cookies).toHaveLength(1)

    const store2 = new SpyStore()
    const app2 = makeApp({ secrets: SECRET, store: store2, saveOnError: true }, boomRoute)
    await listen(app2)
    const saved = await call(app2, '/boom')
    expect(saved.status).toBe(500)
    expect(saved.cookies).toHaveLength(1)
    expect(store2.calls[0]).toStartWith('set:')
  })

  test('a later onSend that replaces (or breaks) the response keeps the cookie', async () => {
    const store = new SpyStore()
    const app = makeApp({ secrets: SECRET, store }, route('/inc', counter), route('/explode', counter))
    app.use(
      Plugin.create({ name: 'replacer' }).on('onSend', ({ request, response }) => {
        if (request.getPathname() === '/explode') throw new Error('later hook failed')
        return new (app.classes.get((response as object).constructor as typeof AsterResponse))().status(201).send({ replaced: true })
      })
    )
    await listen(app)
    const res = await call(app, '/inc')
    expect(res.status).toBe(201)
    expect(JSON.parse(res.body)).toEqual({ replaced: true })
    const line = res.cookies[0]!
    expect(store.calls).toEqual([`set:${idOf(line)}:1800`])
    expect(JSON.parse((await call(app, '/inc', pair(line))).body)).toEqual({ replaced: true })
    expect((await store.inner.get(idOf(line)))?.data).toEqual({ n: 2 })

    // The final `onSend` sees the 500 that replaced the hook that threw: without `saveOnError` nothing is saved or sent.
    store.calls.length = 0
    const broken = await call(app, '/explode')
    expect(broken.status).toBe(500)
    expect(broken.cookies).toEqual([])
    expect(store.calls).toEqual([])
  })

  test('final onSend: the fallback 500 carries the cookie (saveOnError) and the store is written once', async () => {
    const store = new SpyStore()
    const seen: unknown[] = []
    const app = makeApp({ secrets: SECRET, store, saveOnError: true }, route('/explode', counter))
    app.use(
      Plugin.create({ name: 'breaker' }).on('onSend', ({ request }) => {
        seen.push(request.locals.session?.done)
        throw new Error('later hook failed')
      }, { order: 'last' })
    )
    await listen(app)
    const broken = await call(app, '/explode')
    expect(broken.status).toBe(500)
    expect(broken.cookies).toHaveLength(1)
    expect(broken.cookies[0]).not.toContain('Max-Age=0')
    expect(store.calls).toEqual([`set:${idOf(broken.cookies[0])}:1800`])
    // State in `request.locals`; the regular hook runs before the final one (nothing persisted yet).
    expect(seen).toEqual([false])
  })

  test('final onSend re-run by the adapter error path applies the cookie without a second write', async () => {
    const store = new SpyStore()
    const app = makeApp({ secrets: SECRET, store, saveOnError: true }, route('/inc', counter))
    await listen(app)
    const raw = new globalThis.Request('http://local/inc')
    const request = new (app.classes.get(Request))<Runtime.Bun>(raw, {
      getBody: () => undefined,
      getHeaders: () => ({}),
      getMethod: () => 'GET',
      getPathname: () => '/inc'
    })
    let attempts = 0
    // The first `send` throws: the adapter builds the 500 and runs the `onSend` hooks again (the final one too).
    const response = (await app.driver.dispatch(request, (r) => {
      if (attempts++ === 0) throw new Error('send failed')
      return r
    })) as AsterResponse
    const out = response.toResponse()
    expect(out.status).toBe(500)
    expect(out.headers.getSetCookie()).toHaveLength(1)
    expect(store.calls.filter((c) => c.startsWith('set'))).toHaveLength(1)
    expect(request.locals.session?.done).toBe(true)
  })

  test('finalize twice does not repeat stale destroys', async () => {
    const store = new SpyStore()
    const app = makeApp({ secrets: SECRET, store }, route('/inc', counter), route('/login', async ({ request, response }) => {
      ;(await request.session()).regenerate()
      return response.success({})
    }))
    app.use(Plugin.create({ name: 'again' }).on('onSend', async ({ request, response }) => {
      await SessionManager.finalize(request, response)
    }))
    await listen(app)
    const line = (await call(app, '/inc')).cookies[0]!
    store.calls.length = 0
    await call(app, '/login', pair(line))
    expect(store.calls.filter((c) => c.startsWith('destroy'))).toEqual([`destroy:${idOf(line)}`])
    expect(store.calls.filter((c) => c.startsWith('set'))).toHaveLength(1)
  })

  test('store failures become 500 without leaking a session cookie', async () => {
    setSystemTime(NOW)
    const store = new SpyStore()
    const app = makeApp({ secrets: SECRET, store }, route('/inc', counter), route('/read', reader))
    const rolling = makeApp({ secrets: SECRET, store, rolling: true }, route('/read', reader))
    const leaving = makeApp({ secrets: SECRET, store }, route('/logout', async ({ request, response }) => {
      ;(await request.session()).destroy()
      return response.success({})
    }))
    await listen(leaving)
    await listen(app)
    await listen(rolling)
    const line = (await call(app, '/inc')).cookies[0]!
    store.failGet = true
    expect((await call(app, '/inc', pair(line))).status).toBe(500)
    store.failGet = false
    store.failSet = true
    logs.error.mockClear()
    const failedSet = await call(app, '/inc', pair(line))
    expect(failedSet.status).toBe(500)
    expect(failedSet.cookies).toEqual([])
    expect(logs.error).toHaveBeenCalled()
    store.failSet = false

    store.failTouch = true
    const failedTouch = await call(rolling, '/read', pair(line))
    expect(failedTouch.status).toBe(500)
    expect(failedTouch.cookies).toEqual([])
    store.failTouch = false

    store.failDestroy = true
    const failedDestroy = await call(leaving, '/logout', pair(line))
    expect(failedDestroy.status).toBe(500)
    expect(failedDestroy.cookies).toEqual([])
  })

  describe('with cookiePlugin (shared cookie state)', () => {
    const both = (cookie: Parameters<typeof cookiePlugin.config>[0] & object, session: SessionConfig, order: 'cookie-first' | 'session-first' = 'cookie-first') => {
      const base = new AsterFlow({ driver: new Adapter({ runtime: Runtime.Bun, listen: () => {} }) })
      const options = { store: new MemoryStore({ cleanupInterval: 0 }), ...session }
      const app = order === 'cookie-first'
        ? base.use(cookiePlugin, cookie).use(sessionPlugin, options)
        : base.use(sessionPlugin, options).use(cookiePlugin, cookie)
      return track(app)
    }
    async function send(app: Pick<App, 'classes' | 'driver'>, path: string) {
      const raw = new globalThis.Request(`http://local${path}`)
      const request = new (app.classes.get(Request))<Runtime.Bun>(raw, {
        getBody: () => undefined,
        getHeaders: () => ({}),
        getMethod: () => raw.method,
        getPathname: () => path
      })
      const response = (await app.driver.dispatch(request, (r) => r)) as AsterResponse
      return { lines: response.toResponse().headers.getSetCookie(), plugin: response.getSetCookies?.() }
    }

    test('reuses the cookie plugin secrets and defaults; one line per scope', async () => {
      const app = both({ secrets: SECRET, defaults: { secure: true, domain: 'example.com', maxAge: 99 } }, { cookie: { sameSite: 'strict' } })
      app.controller(route('/both', async ({ request, response }) => {
        ;(await request.session()).set('n', 1)
        // Ambient: the cookie helpers exist in an app with the plugin.
        response.cookie?.('theme', 'dark')
        return response.success({})
      }))
      app.controller(route('/clash', async ({ request, response }) => {
        ;(await request.session()).set('n', 1)
        // Same scope as the sid (name + Domain + Path): the session line replaces this one.
        response.clearCookie?.('sid', { domain: 'example.com', path: '/' })
        return response.success({})
      }))
      await listen(app)

      const { lines, plugin } = await send(app, '/both')
      expect(lines).toHaveLength(2)
      expect(lines[0]).toBe('theme=dark; Max-Age=99; Domain=example.com; Path=/; HttpOnly; Secure; SameSite=Lax')
      const sid = lines[1]!
      // Cookie defaults (Domain/Secure) under the session options (SameSite=Strict); Max-Age comes from idleTimeout.
      expect(sid).toMatch(/^sid=[^;]+; Max-Age=1800; Domain=example\.com; Path=\/; HttpOnly; Secure; SameSite=Strict$/)
      expect(new CookieSigner(SECRET).verify('sid', decodeURIComponent(pair(sid).slice(4)))).toBeString()
      // The session line goes through the scope map of cookiePlugin.
      expect(plugin).toEqual(lines)

      const clash = await send(app, '/clash')
      expect(clash.lines).toHaveLength(1)
      expect(clash.lines[0]).toStartWith('sid=')
      expect(clash.lines[0]).toContain('Max-Age=1800')
    })

    test('registration order does not matter', async () => {
      const app = both({ secrets: SECRET }, {}, 'session-first')
      app.controller(route('/s', async ({ request, response }) => {
        ;(await request.session()).set('n', 1)
        return response.success({})
      }))
      await listen(app)
      const { lines } = await send(app, '/s')
      expect(lines).toHaveLength(1)
      expect(new CookieSigner(SECRET).verify('sid', decodeURIComponent(pair(lines[0]).slice(4)))).toBeString()
    })

    test('own session secrets win over the cookie plugin ones', async () => {
      const app = both({ secrets: OLD_SECRET }, { secrets: SECRET })
      app.controller(route('/s', async ({ request, response }) => {
        ;(await request.session()).set('n', 1)
        return response.success({})
      }))
      await listen(app)
      const value = decodeURIComponent(pair((await send(app, '/s')).lines[0]).slice(4))
      expect(new CookieSigner(SECRET).verify('sid', value)).toBeString()
      expect(new CookieSigner(OLD_SECRET).verify('sid', value)).toBeUndefined()
    })

    test('SECRET_MISSING when neither plugin has secrets', async () => {
      const app = both({}, {})
      await expect(listen(app)).rejects.toMatchObject({ code: 'SECRET_MISSING' })
    })
  })
})

describe('Session', () => {
  type Data = { a?: number, b?: { c: number } }
  const make = (init: Partial<ConstructorParameters<typeof Session<Data>>[0]> = {}) =>
    new Session<Data>({ id: 'x', data: {}, createdAt: 1, expiresAt: 2, isNew: true, generateId: () => 'y', ...init })

  test('data API and flags', () => {
    const s = make()
    expect([s.id, s.isNew, s.isModified, s.isDestroyed, s.isTouched, s.createdAt, s.expiresAt]).toEqual(['x', true, false, false, false, 1, 2])
    expect(s.has('a')).toBe(false)
    expect(s.delete('a')).toBe(false)
    expect(s.isModified).toBe(false)
    s.set('a', 1).assign({ b: { c: 2 } })
    expect(s.get('a')).toBe(1)
    expect(s.data).toEqual({ a: 1, b: { c: 2 } })
    expect(Object.isFrozen(s.data)).toBe(true)
    expect(s.delete('a')).toBe(true)
    expect(JSON.stringify(s)).toBe('{"b":{"c":2}}')
    expect(s.markModified().isModified).toBe(true)
    expect(s.regenerate()).toBe(s)
    expect(s.id).toBe('y')
    expect(s.destroy()).toBeUndefined()
    for (const fn of [() => s.touch(), () => s.markModified(), () => s.assign({}), () => s.delete('b'), () => s.regenerate()]) expect(fn).toThrow(SessionError)
  })

  test('stale IDs are reported to the manager callback', () => {
    const stale: string[] = []
    const s = make({ isNew: false, onStale: (id) => stale.push(id) })
    s.regenerate()
    s.destroy()
    expect(stale).toEqual(['x'])
    const t = make({ isNew: false, onStale: (id) => stale.push(id) })
    t.destroy()
    expect(stale).toEqual(['x', 'x'])
  })

  test('prototype pollution keys are ignored', () => {
    const payload = JSON.parse('{"__proto__":{"polluted":1},"constructor":2,"prototype":3,"a":1}') as Data
    const s = make({ data: payload })
    expect(s.has('__proto__' as keyof Data)).toBe(false)
    expect(s.toJSON()).toEqual({ a: 1 })
    s.assign(payload)
    s.set('__proto__' as keyof Data, { polluted: 1 } as never)
    expect(s.toJSON()).toEqual({ a: 1 })
    expect((s.data as Record<string, unknown>).polluted).toBeUndefined()
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
})

describe('adapters', () => {
  /** Output of each adapter: Bun/Fastify use `toResponse`, Express uses `toServerResponse`. */
  const senders = {
    [Runtime.Bun]: (r: AsterResponse) => r.toResponse({ method: 'GET' }).headers.getSetCookie(),
    [Runtime.Fastify]: (r: AsterResponse) => r.toResponse({ method: 'GET' }).headers.getSetCookie(),
    [Runtime.Express]: (r: AsterResponse) => {
      let out: unknown
      const fake = { writeHead: (_: number, headers: Record<string, unknown>) => { out = headers['set-cookie'] }, end: () => {} }
      void r.toServerResponse(fake as unknown as Parameters<AsterResponse['toServerResponse']>[0])
      return (out ?? []) as string[]
    }
  }

  /**
   * Builds the raw request of each runtime. Bun gets the real web `Request`; Fastify/Express
   * get a stand-in (the plugin only reads headers through `RequestAbstract`), typed
   * explicitly as the raw request of the runtime in a single place.
   */
  const web = (cookie?: string) => new globalThis.Request('http://local/inc', cookie === undefined ? {} : { headers: { cookie } })
  type Raw<R extends Runtime> = ConstructorParameters<typeof Request<R>>[0]

  async function roundTrip<R extends Runtime>(driver: Adapter<R> & AnyAdapter, toRaw: (r: globalThis.Request) => Raw<R>, send: (r: AsterResponse) => string[]) {
    const store = new SpyStore()
    const app = track(new AsterFlow({ driver }).use(sessionPlugin, { secrets: SECRET, store }))
    app.controller(route('/inc', counter))
    await listen(app)
    const dispatch = async (cookie?: string) => {
      const raw = web(cookie)
      const request = new (app.classes.get(Request))<R>(toRaw(raw), {
        getBody: () => undefined,
        getHeaders: () => Object.fromEntries(raw.headers) as Record<string, string>,
        getMethod: () => raw.method,
        getPathname: () => new URL(raw.url).pathname
      })
      // `app.driver` is the copy bound to the app (Object.create); `driver` is only the prototype.
      return (await app.driver.dispatch(request, send)) ?? []
    }
    const first = await dispatch()
    expect(first.filter((l) => l.startsWith('sid='))).toHaveLength(1)
    const second = await dispatch(pair(first[0]))
    expect(second).toHaveLength(1)
    expect(idOf(second[0])).toBe(idOf(first[0]))
    expect((await store.inner.get(idOf(first[0])))?.data).toEqual({ n: 2 })
  }

  test('login round trip emits exactly one sid Set-Cookie (bun)', () =>
    roundTrip(new Adapter({ runtime: Runtime.Bun, listen: () => {} }), (r) => r, senders[Runtime.Bun]))
  test('login round trip emits exactly one sid Set-Cookie (fastify)', () =>
    roundTrip(new Adapter({ runtime: Runtime.Fastify, listen: () => {} }), (r) => r as unknown as Raw<Runtime.Fastify>, senders[Runtime.Fastify]))
  test('login round trip emits exactly one sid Set-Cookie (express)', () =>
    roundTrip(new Adapter({ runtime: Runtime.Express, listen: () => {} }), (r) => r as unknown as Raw<Runtime.Express>, senders[Runtime.Express]))
})
