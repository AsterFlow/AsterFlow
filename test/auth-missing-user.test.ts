import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { AsterFlow, Logger } from '../core/src/index'
import { Adapter, Runtime } from '../packages/adapter/src/index'
import { Request, type AsterRequest } from '../packages/request/src/index'
import type { AsterResponse } from '../packages/response/src/index'
import { Method } from '../packages/router/src/index'
import { ApiKeyStrategy, AuthError, AuthMiddleware, AuthResult, AuthStrategy, BearerStrategy, authPlugin, type AuthOutcome } from '../plugins/auth/src/index'
import { JWT } from '../plugins/jwt/src/index'

const SECRET = 'auth-test-secret-with-at-least-32-bytes!!'
const NOBODY = [null, undefined, false] as const
const jwt = new JWT({ secret: SECRET, sign: { expiresIn: '1h' } })
const driver = new Adapter({ runtime: Runtime.Node, listen: () => {} })

class CustomStrategy extends AuthStrategy<unknown> {
  readonly name = 'custom'
  readonly scheme = 'Custom'

  constructor(private readonly outcome: unknown) {
    super()
  }

  authenticate(): AuthOutcome<unknown> {
    return this.outcome as AuthOutcome<unknown>
  }
}

let handled = 0

async function start(strategy: AuthStrategy<unknown>) {
  const app = new AsterFlow({ driver })
    .use(authPlugin, { strategies: [strategy] })
    .controller(new Method({ path: '/me' }).auth().handler(({ response }) => {
      handled++
      return response.success({ secret: 42 })
    }))
    .controller(new Method({ path: '/middleware' }).use(new AuthMiddleware([strategy])).handler(({ response }) => {
      handled++
      return response.success({ secret: 42 })
    }))
    .controller(new Method({ path: '/optional' }).auth({ optional: true }).handler(({ response }) => {
      handled++
      return response.success({ secret: 42 })
    }))
  await (Reflect.apply(app.listen, app, [{}]) as Promise<void>)
  return async (path: string, headers: Record<string, string>) => {
    const request = new (app.classes.get(Request))({} as never, {
      getBody: () => undefined,
      getHeaders: () => headers,
      getMethod: () => 'GET',
      getPathname: () => path
    }) as AsterRequest
    return await app.driver.dispatch(request as never, (response) => response) as AsterResponse
  }
}

let logs: ReturnType<typeof spyOn>[]
beforeAll(() => {
  logs = (['warn', 'error', 'debug'] as const).map((level) => spyOn(Logger.prototype, level).mockImplementation(() => {}))
})
afterAll(() => {
  for (const spy of logs) spy.mockRestore()
})

describe('a lookup that finds nobody never authenticates', () => {
  const cases: [string, (nobody: typeof NOBODY[number]) => AuthStrategy<unknown>, () => Promise<Record<string, string>>][] = [
    ['ApiKeyStrategy.validate', (nobody) => new ApiKeyStrategy({ validate: async () => nobody }), async () => ({ 'x-api-key': 'attacker' })],
    ['ApiKeyStrategy.keys', (nobody) => new ApiKeyStrategy({ keys: { attacker: nobody } }), async () => ({ 'x-api-key': 'attacker' })],
    ['BearerStrategy.toUser', (nobody) => new BearerStrategy({ jwt, toUser: async () => nobody }), async () => ({ authorization: `Bearer ${await jwt.sign({ sub: 'deleted' })}` })],
    ['a custom strategy', (nobody) => new CustomStrategy({ status: 'success', user: nobody }), async () => ({})]
  ]

  for (const [name, strategy, credentials] of cases) {
    test(name, async () => {
      handled = 0
      for (const nobody of NOBODY) {
        const call = await start(strategy(nobody))
        for (const path of ['/me', '/middleware', '/optional']) {
          const response = await call(path, await credentials())
          expect(response.getStatus()).toBe(401)
          expect(response.body).toMatchObject({ code: 'TOKEN_INVALID' })
        }
      }
      expect(handled).toBe(0)
    })
  }

  test('a custom strategy that returns something else is a server failure', async () => {
    handled = 0
    for (const outcome of [undefined, null, {}, { user: { id: 1 } }, { status: 'ok', user: { id: 1 } }]) {
      const response = await (await start(new CustomStrategy(outcome)))('/me', {})
      expect(response.getStatus()).toBe(500)
    }
    expect(handled).toBe(0)
  })

  test('falsy values that are not "nobody" stay valid users', () => {
    for (const user of [0, '', { id: '' }]) expect(AuthResult.fromUser(user)).toEqual({ status: 'success', user })
  })
})

describe('AuthError thrown by a lookup keeps its code', () => {
  const blocked = () => {
    throw new AuthError('blocked', 'TOKEN_INVALID')
  }

  test('validate() and toUser() can answer 401; other exceptions stay 503 and 500', async () => {
    const token = `Bearer ${await jwt.sign({ sub: 'x' })}`
    const crash = () => {
      throw new Error('db down')
    }
    expect((await (await start(new ApiKeyStrategy({ validate: blocked })))('/me', { 'x-api-key': 'k' })).getStatus()).toBe(401)
    expect((await (await start(new BearerStrategy({ jwt, toUser: blocked })))('/me', { authorization: token })).getStatus()).toBe(401)
    expect((await (await start(new ApiKeyStrategy({ validate: crash })))('/me', { 'x-api-key': 'k' })).getStatus()).toBe(503)
    expect((await (await start(new BearerStrategy({ jwt, toUser: crash })))('/me', { authorization: token })).getStatus()).toBe(500)
  })
})

describe('strategies are checked by listen()', () => {
  test('a short or missing JWT secret fails the boot', async () => {
    await expect(start(new BearerStrategy({ jwt: { secret: 'short' } }))).rejects.toMatchObject({ code: 'KEY_TOO_SHORT' })
    await expect(start(new BearerStrategy({ jwt: { secret: undefined } }))).rejects.toMatchObject({ code: 'CONFIG_INVALID' })
  })

  test('ready() of a custom strategy runs once per app', async () => {
    let calls = 0
    class Slow extends CustomStrategy {
      override async ready() {
        calls++
      }
    }
    await start(new Slow({ status: 'skip' }))
    expect(calls).toBe(1)
  })
})

test('the strategies, which hold the keys, never reach the plugins of a handler', async () => {
  let seen: object = {}
  const app = new AsterFlow({ driver })
    .use(authPlugin, { strategies: [new ApiKeyStrategy({ keys: { 'a-key-of-the-service': { id: 'svc' } } })] })
    .controller(new Method({ path: '/plugins' }).handler(({ response, plugins }) => {
      seen = plugins
      return response.success({})
    }))
  await (Reflect.apply(app.listen, app, [{}]) as Promise<void>)
  const request = new (app.classes.get(Request))({} as never, { getBody: () => undefined, getHeaders: () => ({}), getMethod: () => 'GET', getPathname: () => '/plugins' })
  await app.driver.dispatch(request as never, (response) => response)
  expect(seen).not.toHaveProperty('strategies')
  expect(app.plugin(authPlugin)?.strategies).toHaveLength(1)
})
