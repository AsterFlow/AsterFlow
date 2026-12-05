import { AsterFlow } from 'asterflow'
import { Method, Middleware, type MethodClass, type RouteExtensions } from '@asterflow/router'
import { kfg } from '@asterflow/kfg'
import { c } from 'kfg'
import { z } from 'zod'
import websocketDefault, {
  WebSocketConnection,
  WebSocketHub,
  websocketPlugin,
  type AnyWebSocketRouteOptions,
  type WebSocketOriginPolicy,
  type WebSocketParams,
  type WebSocketRequest,
  type WebSocketSendStatus
} from '@asterflow/websocket'
import { describe, expect, test } from 'tstyche'

describe('.ws() route extension', () => {
  test('schema infers the message data (zod)', () => {
    new Method({ path: '/chat' }).ws({
      schema: z.object({ t: z.string() }),
      message(_conn, data) {
        expect(data).type.toBe<{ t: string }>()
      }
    })
  })

  test('schema infers the message data (kfg)', () => {
    new Method({ path: '/n' }).ws({
      schema: kfg(c.object({ n: c.number() })),
      message(_conn, data) {
        expect(data.n).type.toBe<number>()
      }
    })
  })

  test('without schema the data is raw', () => {
    new Method({ path: '/raw' }).ws({
      message(_conn, data) {
        expect(data).type.toBe<string | Uint8Array>()
      }
    })
  })

  test('params come from the path and data from the upgrade hook', () => {
    new Method({ path: '/chat/:room/:id' }).ws({
      upgrade: () => ({ user: 'ana' }),
      open(conn) {
        expect(conn.params).type.toBe<{ room: string } & { id: string }>()
        expect(conn.data.user).type.toBe<string>()
        expect(conn.send('x')).type.toBe<WebSocketSendStatus>()
      }
    })
  })

  test('the upgrade hook receives the middleware context and the event hooks may be async', () => {
    new Method({ path: '/ctx' }).ws({
      upgrade(_request, context) {
        expect(context).type.toBe<Record<string, unknown>>()
        return true
      },
      async close() {},
      async error() {},
      async drain() {}
    })
    // @ts-expect-error A hook that does not answer would refuse every client.
    new Method({ path: '/ctx' }).ws({ upgrade() {} })
  })

  test('the context of the upgrade hook is typed by the middlewares of the route', () => {
    const account = new Middleware({ name: 'account', onRun: ({ next }) => next({ user: 'x' }) })
    const level = new Middleware({ name: 'level', onRun: ({ next }) => next({ level: 1 }) })
    new Method({ path: '/ctx' }).use([account, level]).ws({
      upgrade(_request, context) {
        expect(context.user).type.toBe<string>()
        expect(context.level).type.toBe<number>()
        return { user: context.user }
      },
      open(conn) {
        expect(conn.data).type.toBe<{ user: string }>()
      }
    })
  })

  test('typed path params follow the url-parser annotations', () => {
    new Method({ path: '/n/:id.number/:on.boolean/:name' }).ws({
      open(conn) {
        expect(conn.params).type.toBe<{ id: number } & ({ on: boolean } & { name: string })>()
      }
    })
  })

  test('.ws() keeps the builder chain and RouteExtensions.ws is optional', () => {
    const route = new Method({ path: '/x' }).ws({})
    expect(route).type.toBeAssignableTo<MethodClass<any>>()
    expect(route.handler(({ response }) => response.success({}))).type.not.toBe<never>()
    expect<RouteExtensions['ws']>().type.toBe<AnyWebSocketRouteOptions | undefined>()
  })

  test('path-less route (fs style): new Method().type(GET).ws() compiles with untyped params', () => {
    new Method().type(Method.GET).ws({
      schema: z.object({ text: z.string() }),
      open(conn) {
        expect(conn.params).type.toBe<Record<string, string>>()
      },
      message(_conn, data) {
        expect(data).type.toBe<{ text: string }>()
      }
    })
  })

  test('.ws() result hides internal route members (builder surface only)', () => {
    const route = new Method().type(Method.GET).ws({})
    expect(route).type.not.toHaveProperty('extensions')
    expect(route).type.not.toHaveProperty('methods')
    expect(route).type.not.toHaveProperty('middlewares')
    expect(route).type.not.toHaveProperty('path')
    expect(route).type.not.toHaveProperty('name')
    expect(route).type.not.toHaveProperty('getHandler')
    expect(route).type.not.toHaveProperty('getSchema')
    expect(route).type.not.toHaveProperty('mount')
    expect(route).type.toHaveProperty('handler')
  })

  test('message data rejects wrong usage', () => {
    new Method({ path: '/chat' }).ws({
      schema: z.object({ t: z.string() }),
      message(_conn, data) {
        expect(data).type.not.toHaveProperty('missing')
      }
    })
  })
})

describe('plugin', () => {
  test('default export and app.websocket', () => {
    expect(websocketDefault).type.toBe(websocketPlugin)
    const app = new AsterFlow().use(websocketPlugin, { maxPayload: 1024 })
    expect(app.websocket).type.toBe<WebSocketHub>()
    expect(app.websocket.broadcast('x')).type.toBe<number>()
    expect(app.websocket.closeAll()).type.toBe<Promise<void>>()
  })

  test('WebSocketParams', () => {
    expect<WebSocketParams<'/a/:b=number'>>().type.toBe<{ b: string }>()
    expect<WebSocketParams<string>>().type.toBe<Record<string, string>>()
    expect<WebSocketParams<'/plain'>>().type.toBe<{}>()
  })

  test('connection close accepts a number code', () => {
    expect<WebSocketConnection['close']>().type.toBe<(code?: number, reason?: string) => void>()
  })
})

describe('origin policy', () => {
  test('a function policy may receive no request (direct checkOrigin calls)', () => {
    const policy: WebSocketOriginPolicy = (origin, request) => {
      expect(origin).type.toBe<string>()
      expect(request).type.toBe<WebSocketRequest | undefined>()
      return true
    }
    expect<Parameters<Extract<WebSocketOriginPolicy, (...args: never[]) => boolean>>[1]>().type.toBe<WebSocketRequest | undefined>()
    expect(policy).type.not.toBe<never>()
  })
})
