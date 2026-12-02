import { Adapter, Runtime } from '@asterflow/adapter'
import { AsterFlow } from 'asterflow'
import { AsterRequest } from '@asterflow/request'
import { cookiePlugin, CookieState, type CookieSigner, type ResolvedCookieState } from '@asterflow/cookie'
import {
  MemoryStore,
  Session,
  SessionError,
  sessionPlugin,
  type SessionConfig,
  type SessionData,
  type SessionErrorCode,
  type SessionRecord,
  type SessionSetOptions,
  type SessionStore
} from '@asterflow/session'
import { SessionManager } from '../plugins/session/src/controllers/SessionManager'
import { describe, expect, test } from 'tstyche'

declare module '@asterflow/session' {
  interface SessionData {
    userId?: string
    visits?: number
  }
}

describe('request.session()', () => {
  test('returns a typed session', () => {
    const request = {} as AsterRequest
    expect(request.session()).type.toBe<Promise<Session>>()
  })

  test('augmented SessionData drives get/set', async () => {
    const session = await ({} as AsterRequest).session()
    expect(session.get('userId')).type.toBe<string | undefined>()
    expect(session.get('visits')).type.toBe<number | undefined>()
    expect(session.set('visits', 1)).type.toBe<Session>()
    expect(session.set).type.not.toBeCallableWith('visits', 'x')
    expect(session.get).type.not.toBeCallableWith('unknown')
    expect(session.data).type.toBe<Readonly<Partial<SessionData>>>()
    expect(session.data.userId).type.toBe<string | undefined>()
  })

  test('generic session', () => {
    const session = {} as Session<{ cart: string[] }>
    expect(session.get('cart')).type.toBe<string[] | undefined>()
    expect(session.regenerate({ keep: false, resetAbsolute: true })).type.toBe<Session<{ cart: string[] }>>()
    expect(session.destroy()).type.toBe<void>()
    expect(session.touch()).type.toBe<Session<{ cart: string[] }>>()
  })
})

describe('config and stores', () => {
  test('MemoryStore satisfies SessionStore', () => {
    expect(new MemoryStore()).type.toBeAssignableTo<SessionStore>()
    expect<SessionConfig>().type.toBeAssignableFrom({ secrets: 'x', store: new MemoryStore(), rolling: true })
    expect<SessionConfig>().type.not.toBeAssignableFrom({ idleTimeout: '10' })
    expect<SessionConfig>().type.not.toBeAssignableFrom({ cookie: { sameSite: 'bogus' } })
    expect<SessionConfig>().type.not.toBeAssignableFrom({ saveOnError: 'yes' })
    expect<SessionConfig>().type.toBeAssignableFrom({ cookie: { sameSite: 'strict' as const, secure: true, domain: 'x.com', path: '/' } })
  })

  test('the data type comes only from SessionData (declaration merging)', () => {
    // The config is not generic: a store of another shape is refused.
    expect<SessionConfig>().type.not.toBeAssignableFrom({ store: new MemoryStore<{ visits: string }>() })
    expect<SessionConfig>().type.toBeAssignableFrom({ store: new MemoryStore<{ userId?: string, visits?: number }>() })
    expect<SessionConfig['store']>().type.toBe<SessionStore | undefined>()
  })

  test('secrets is optional in .use() (it may come from cookiePlugin); listen() checks SECRET_MISSING', () => {
    const app = new AsterFlow({ driver: new Adapter({ runtime: Runtime.Node, listen: () => {} }) })
    // The presence of `cookiePlugin` cannot be typed: without secrets in either one, `listen()` throws SECRET_MISSING.
    expect(app.use(sessionPlugin)).type.not.toRaiseError()
    expect(app.use(sessionPlugin, { cookieName: 'sid' })).type.not.toRaiseError()
    expect(new AsterFlow({ driver: new Adapter({ runtime: Runtime.Node, listen: () => {} }) })
      .use(cookiePlugin, { secrets: 's' })
      .use(sessionPlugin, {})).type.not.toRaiseError()
    expect(CookieState.for(app)).type.toBe<ResolvedCookieState | undefined>()
    expect(SessionManager.resolve({}, CookieState.for(app)).signer).type.toBe<CookieSigner>()
    // @ts-expect-error - tipo errado.
    app.use(sessionPlugin, { secrets: 42 })
    expect(app.use(sessionPlugin, { secrets: 'a-secret' })).type.not.toRaiseError()
    expect(app.use(sessionPlugin, { secrets: ['new', 'old'], rolling: true })).type.not.toRaiseError()
  })

  test('custom store shape', () => {
    const store: SessionStore = {
      get: (): SessionRecord | undefined => undefined,
      set: (_id, _record, _ttl, options) => {
        expect(options).type.toBe<SessionSetOptions>()
        return options.create
      },
      destroy: async () => {},
      touch: () => false
    }
    expect(store).type.toBeAssignableTo<SessionStore>()
    expect<SessionStore['set']>().type.not.toBeAssignableFrom(() => {})
  })

  test('error codes and plugin', () => {
    expect(new SessionError('x', 'DESTROYED').code).type.toBe<SessionErrorCode>()
    expect(sessionPlugin.name).type.toBe<'session'>()
  })
})
