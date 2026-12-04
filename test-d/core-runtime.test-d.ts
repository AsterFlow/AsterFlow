import {
  Adapter,
  Runtime,
  UpgradeRegistry,
  adapters,
  type CloseOptions,
  type ServerHandle,
  type UpgradeContext
} from '@asterflow/adapter'
import { Plugin } from '@asterflow/plugin'
import { AsterRequest, type Request, type RequestAbstract } from '@asterflow/request'
import { AsterResponse, ResponseStreamError, type OutgoingResponse, type StreamBody } from '@asterflow/response'
import { AsterFlow } from 'asterflow'
import type { Server as BunServer } from 'bun'
import type { IncomingMessage, Server as HttpServer } from 'http'
import { describe, expect, test } from 'tstyche'

describe('Adapter server lifecycle types', () => {
  test('adapter.server is the runtime native server', () => {
    expect(adapters.node.server).type.toBe<HttpServer | undefined>()
    expect(adapters.bun.server).type.toBe<BunServer<unknown> | undefined>()
    expect(adapters.node.handle).type.toBe<ServerHandle<Runtime.Node> | undefined>()
  })

  test('close() takes CloseOptions and resolves void', () => {
    expect(adapters.node.close()).type.toBe<Promise<void>>()
    expect(adapters.node.close).type.toBeCallableWith({ force: true })
    expect(adapters.node.close).type.not.toBeCallableWith({ force: 'yes' })
    expect(new AsterFlow().close).type.toBeCallableWith({ force: true } satisfies CloseOptions)
    expect(new AsterFlow().close()).type.toBe<Promise<void>>()
  })

  test('onUpgrade handlers receive the runtime-specific context', () => {
    adapters.node.onUpgrade((context) => {
      expect(context.runtime).type.toBe<Runtime.Node>()
      expect(context.raw).type.toBe<IncomingMessage>()
      expect(context.head).type.toBe<Buffer>()
      return true
    })
    adapters.bun.onUpgrade((context) => {
      expect(context.raw).type.toBe<globalThis.Request>()
      expect(context.server).type.toBe<BunServer<unknown>>()
      return context.server.upgrade(context.raw, { data: undefined })
    })
    expect(adapters.node.onUpgrade(() => false)).type.toBe<() => void>()
    expect(adapters.node.onUpgrade).type.not.toBeCallableWith(() => 'yes')
  })

  test('UpgradeContext is discriminated by runtime', () => {
    expect<UpgradeContext<Runtime.Bun>['runtime']>().type.toBe<Runtime.Bun>()
    expect<UpgradeContext<Runtime.Node>['request']>().type.toBe<Request<Runtime.Node>>()
    expect<UpgradeContext['runtime']>().type.toBe<Runtime>()
  })

  test('UpgradeRegistry is typed per runtime', () => {
    const registry = new UpgradeRegistry<Runtime.Bun>()
    expect(registry.size).type.toBe<number>()
    expect(registry.run).type.toBeCallableWith({} as UpgradeContext<Runtime.Bun>)
    expect(adapters.bun.upgrades).type.toBe<UpgradeRegistry<Runtime.Bun>>()
    registry.setBunWebSocket<{ id: string }>({ message(ws) { expect(ws.data.id).type.toBe<string>() } })
  })

  test('onSend is a per-adapter callback', () => {
    expect(new Adapter({ runtime: Runtime.Node, listen: () => {} }).onSend).type.toBe<
      ((request: Request<Runtime.Node>, response: AsterResponse) => Promise<AsterResponse> | AsterResponse) | undefined
    >()
  })
})

describe('Plugin hooks for the runtime lifecycle', () => {
  test('beforeClose, onClose and onSend are accepted with the right arguments', () => {
    Plugin.create({ name: 'lifecycle' })
      .config({ flag: true })
      .on('beforeClose', ({ instance, context }) => {
        expect(context.flag).type.toBe<boolean>()
        expect(instance.close).type.toBeCallableWith()
      })
      .on('onClose', ({ context }) => {
        expect(context.flag).type.toBe<boolean>()
      })
      .on('onSend', ({ response, router, context }) => {
        expect(response).type.toBe<AsterResponse>()
        expect(context.flag).type.toBe<boolean>()
        expect(router?.path).type.toBe<string | undefined>()
        return response
      })
  })

  test('unknown hooks are still rejected', () => {
    expect(Plugin.create({ name: 'x' }).on).type.not.toBeCallableWith('onShutdown', () => {})
  })
})

describe('Response streaming types', () => {
  test('stream() accepts every StreamBody and sets Content-Type', () => {
    const response = new AsterResponse().stream(new Blob([]))
    expect(response.context.header['Content-Type']).type.toBe<string>()
    expect(new AsterResponse().stream).type.toBeCallableWith(new ReadableStream<Uint8Array>(), { length: 1 })
    expect(new AsterResponse().stream).type.toBeCallableWith((async function* () { yield 'a' })())
    expect(new AsterResponse().stream).type.not.toBeCallableWith('text')
  })

  test('serialize() exposes the serialized parts', () => {
    expect(new AsterResponse().serialize()).type.toBe<OutgoingResponse>()
    expect<OutgoingResponse['body']>().type.toBe<string | Uint8Array | StreamBody | null>()
    expect(new AsterResponse().getHeader('x')).type.toBe<string | undefined>()
  })

  test('toServerResponse may return a promise for streams', () => {
    expect<ReturnType<AsterResponse['toServerResponse']>>().type.toBe<void | Promise<void>>()
    expect(new ResponseStreamError('m', { cause: null, aborted: true }).aborted).type.toBe<boolean>()
  })
})

describe('Request streaming types', () => {
  test('a RequestAbstract without the new optional members is still valid', () => {
    const base = { getBody: () => ({}), getHeaders: () => ({}), getMethod: () => 'GET', getTarget: () => '/' }
    expect(base).type.toBeAssignableTo<RequestAbstract>()
  })

  test('AsterRequest exposes getBodyStream and getIp', () => {
    const request = new AsterRequest(Object.create(null), { getBody: () => ({}), getHeaders: () => ({}), getMethod: () => 'GET', getTarget: () => '/' })
    expect(request.getBodyStream()).type.toBe<ReadableStream<Uint8Array> | null>()
    expect(request.getIp()).type.toBe<string | undefined>()
  })

  test('the limit fields removed from the request are not in its type', () => {
    expect<AsterRequest>().type.toHaveProperty('limits')
    expect<AsterRequest>().type.not.toHaveProperty('maxBodyBytes')
    expect<AsterRequest>().type.not.toHaveProperty('bodyTimeoutMs')
    expect<AsterRequest>().type.not.toHaveProperty('drainCap')
    expect<AsterRequest>().type.not.toHaveProperty('drainTimeoutMs')
    expect<AsterRequest>().type.not.toHaveProperty('trustProxy')
  })
})
