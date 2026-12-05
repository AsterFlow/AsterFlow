import { AsterFlow, Runtime, type Adapter, type ListenOptions } from 'asterflow'
import * as request from '@asterflow/request'
import type { AsterResponse } from '@asterflow/response'
import type { Server as BunServer } from 'bun'
import type { Server as HttpServer } from 'http'
import { describe, expect, test } from 'tstyche'

declare const adapter: Adapter
declare const incoming: Parameters<Adapter['dispatch']>[0]

describe('runtime chosen by the process', () => {
  test('the app exposes its runtime and native server', () => {
    const app = new AsterFlow()
    expect(app.runtime).type.toBe<Runtime>()
    expect(app.server).type.toBe<BunServer<unknown> | HttpServer | undefined>()
    expect(app.adapter).type.toBe<Adapter>()
  })

  test('is() narrows runtime and server', () => {
    const app = new AsterFlow()
    if (app.is(Runtime.Bun)) {
      expect(app.runtime).type.toBe<Runtime.Bun>()
      expect(app.server?.upgrade).type.not.toBe<undefined>()
      expect(app.server).type.toBeAssignableTo<BunServer<unknown> | undefined>()
    }
    if (app.is(Runtime.Node)) {
      expect(app.server).type.toBeAssignableTo<HttpServer | undefined>()
      expect(app.server?.address).type.not.toBe<undefined>()
    }
  })

  test('upgrades.set() types ws.data', () => {
    adapter.upgrades.set<{ path: string }>({
      message(ws, message) {
        expect(ws.data).type.toBe<{ path: string }>()
        expect(message).type.toBe<string | Buffer<ArrayBuffer>>()
        ws.send('x')
      }
    })
  })

  test('there is no driver option', () => {
    expect(AsterFlow).type.not.toBeConstructableWith({ driver: {} })
    expect(AsterFlow).type.toBeConstructableWith({ maxBodyBytes: 1 })
  })

  test('listen() takes the options of every runtime', () => {
    const app = new AsterFlow()
    expect(app.listen).type.toBeCallableWith({ port: 0, hostname: '127.0.0.1' } satisfies ListenOptions)
    expect(app.listen).type.toBeCallableWith()
    expect(app.listen).type.not.toBeCallableWith({ port: 0 }, () => {})
    expect(app.listen).type.not.toBeCallableWith({ port: '80' })
    expect(app.listen({ port: 0 })).type.toBe<Promise<void>>()
  })

  test('the request package has no runtime code', () => {
    expect(request).type.not.toHaveProperty('createBunRequest')
    expect(request).type.not.toHaveProperty('createNodeRequest')
    expect(request.Runtime.Bun).type.toBe<Runtime.Bun>()
  })
})

describe('Adapter', () => {
  test('dispatch resolves to what the runtime sender returns', () => {
    expect(adapter.dispatch(incoming, (response: AsterResponse) => response.toResponse())).type.toBe<Promise<Response | undefined>>()
    expect(adapter.dispatch(incoming, async () => 'sent')).type.toBe<Promise<string | undefined>>()
  })

  test('runtime is read-only', () => {
    expect(adapter).type.toHaveProperty('runtime')
    // @ts-expect-error -- the runtime is picked by the process
    adapter.runtime = Runtime.Node
  })
})
