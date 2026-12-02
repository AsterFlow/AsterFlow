import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { AsterFlow, Logger } from '../core/src/index'
import { Adapter, Runtime } from '../packages/adapter/src/index'
import { Request } from '../packages/request/src/index'
import type { AsterResponse } from '../packages/response/src/index'
import { Method, type MethodHandler, type OptionsProps } from '../packages/router/src/index'
import { MemoryStore, SessionStoreCheck, sessionPlugin, type SessionConfig, type SessionRecord, type SessionSetOptions, type SessionStore } from '../plugins/session/src/index'

const SECRET = 'a-session-secret-with-at-least-32-bytes!'

type Handler = MethodHandler<OptionsProps<{ readonly path: string }>>
type AnySession = { get(key: string): unknown, set(key: string, value: unknown): unknown }

/** The Redis store of the README over a Map with real TTLs: `SET ... XX`, `EXPIRE` and `DEL` only. */
class TtlOnlyStore implements SessionStore {
  readonly entries = new Map<string, { value: string, until: number }>()

  #live(id: string) {
    const entry = this.entries.get(id)
    return entry && entry.until > Date.now() ? entry : undefined
  }

  async get(id: string) {
    const entry = this.#live(id)
    return entry ? JSON.parse(entry.value) as SessionRecord : undefined
  }

  async set(id: string, record: SessionRecord, ttl: number, { create }: SessionSetOptions) {
    if (!create && !this.#live(id)) return false
    this.entries.set(id, { value: JSON.stringify(record), until: Date.now() + ttl * 1000 })
    return true
  }

  async touch(id: string, _record: SessionRecord, ttl: number) {
    const entry = this.#live(id)
    if (!entry) return false
    entry.until = Date.now() + ttl * 1000
    return true
  }

  async destroy(id: string) {
    this.entries.delete(id)
  }
}

let logs: ReturnType<typeof spyOn>[]
beforeAll(() => {
  logs = (['warn', 'error', 'debug'] as const).map((level) => spyOn(Logger.prototype, level).mockImplementation(() => {}))
})
afterAll(() => {
  for (const spy of logs) spy.mockRestore()
})

async function start(config: Partial<SessionConfig>, routes: Record<string, Handler>) {
  const app = new AsterFlow({ driver: new Adapter({ runtime: Runtime.Node, listen: () => {} }) })
    .use(sessionPlugin, { secrets: SECRET, store: new MemoryStore({ cleanupInterval: 0 }), ...config })
  for (const [path, handler] of Object.entries(routes)) app.controller(new Method({ path }).handler(handler))
  await (Reflect.apply(app.listen, app, [{}]) as Promise<void>)
  return async (path: string, cookie?: string) => {
    const request = new (app.classes.get(Request))({} as never, {
      getBody: () => undefined,
      getHeaders: (): Record<string, string> => cookie ? { cookie } : {},
      getMethod: () => 'GET',
      getPathname: () => path
    })
    const response = await app.driver.dispatch(request as never, (value) => value) as AsterResponse
    const lines = response.getOutgoing().headers.getSetCookie()
    return { status: response.getStatus(), body: response.body as unknown as Record<string, unknown>, lines, cookie: lines[0]?.split(';')[0] }
  }
}

describe('a request that overlaps a logout or a regenerate', () => {
  for (const [name, makeStore] of [['MemoryStore', () => new MemoryStore({ cleanupInterval: 0 })], ['TTL-only store', () => new TtlOnlyStore()]] as const) {
    for (const ending of ['/logout', '/rotate']) {
      test(`${name}: ${ending} is final even when the slow request saves later`, async () => {
        let loaded = () => {}
        let release = () => {}
        const isLoaded = new Promise<void>((resolve) => loaded = resolve)
        const released = new Promise<void>((resolve) => release = resolve)
        const user: Handler = async ({ request, response }) => response.success({ user: (await request.session() as unknown as AnySession).get('user') ?? null })
        const call = await start({ store: makeStore(), rolling: true }, {
          '/login': async ({ request, response }) => {
            ;(await request.session() as unknown as AnySession).set('user', 'alice')
            return response.success({})
          },
          '/slow': async ({ request, response }) => {
            const session = await request.session() as unknown as AnySession
            loaded()
            await released
            session.set('seen', 1)
            return response.success({})
          },
          '/logout': async ({ request, response }) => {
            ;(await request.session()).destroy()
            return response.success({})
          },
          '/rotate': async ({ request, response }) => {
            ;(await request.session()).regenerate()
            return response.success({})
          },
          '/me': user
        })
        const { cookie } = await call('/login')
        expect((await call('/me', cookie)).body).toEqual({ user: 'alice' })
        const slow = call('/slow', cookie)
        await isLoaded
        const ended = await call(ending, cookie)
        release()
        expect((await slow).lines).toEqual([])
        expect((await call('/me', cookie)).body).toEqual({ user: null })
        if (ending === '/rotate') expect((await call('/me', ended.cookie)).body).toEqual({ user: 'alice' })
      })
    }
  }
})

test('an active session stays alive in a store whose touch() only extends the TTL', async () => {
  const call = await start({ store: new TtlOnlyStore(), idleTimeout: 2 }, {
    '/login': async ({ request, response }) => {
      ;(await request.session() as unknown as AnySession).set('user', 'alice')
      return response.success({})
    },
    '/me': async ({ request, response }) => response.success({ user: (await request.session() as unknown as AnySession).get('user') ?? null })
  })
  const { cookie } = await call('/login')
  for (let step = 0; step < 3; step++) {
    await Bun.sleep(1200)
    expect((await call('/me', cookie)).body).toEqual({ user: 'alice' })
  }
})

describe('SessionStoreCheck', () => {
  test('accepts MemoryStore and the store of the README', async () => {
    await Promise.all([SessionStoreCheck.run(new MemoryStore({ cleanupInterval: 0 })), SessionStoreCheck.run(new TtlOnlyStore())])
  })

  test('lists every rule that a careless store breaks and cleans up', async () => {
    const records = new Map<string, SessionRecord>()
    const upsert = async (id: string, record: SessionRecord) => {
      records.set(id, record)
      return true
    }
    const failure = await SessionStoreCheck.run({ get: async (id) => records.get(id), set: upsert, touch: upsert, destroy: async (id) => { records.delete(id) } })
      .catch((error: unknown) => error as AggregateError)
    expect(failure).toBeInstanceOf(AggregateError)
    const rules = (failure as AggregateError).errors.map((error: Error) => error.message).join('\n')
    for (const rule of ['a logout would be undone', 'touch() must not create the session', 'changing a record', 'a destroyed session must not come back', 'after the TTL', 'keep the data']) {
      expect(rules).toContain(rule)
    }
    expect(records.size).toBe(0)
  })
})
