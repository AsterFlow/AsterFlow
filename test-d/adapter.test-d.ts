import { Adapter, Runtime, adapters, type AnyAdapter, type OptionsDriver } from '@asterflow/adapter'
import type { AsterResponse } from '@asterflow/response'
import { describe, expect, test } from 'tstyche'

declare const request: Parameters<Adapter<Runtime.Node>['dispatch']>[0]

describe('Adapter types', () => {
  test('Adapter keeps the runtime', () => {
    const adapter = new Adapter({ runtime: Runtime.Node, listen: () => {} })

    expect(adapter.runtime).type.toBe<Runtime.Node>()
    expect(adapter).type.toBeAssignableTo<AnyAdapter>()
  })

  test('listen driver is callable with the runtime params', () => {
    type Listen = OptionsDriver<Runtime.Node>['listen']

    expect<Listen>().type.toBeCallableWith({ port: 0 })
  })

  test('dispatch resolves to what the runtime sender returns', () => {
    const node = new Adapter({ runtime: Runtime.Node, listen: () => {} })

    expect(node.dispatch(request, (response: AsterResponse) => response.toResponse())).type.toBe<Promise<Response | undefined>>()
    expect(node.dispatch(request, async () => 'sent')).type.toBe<Promise<string | undefined>>()
  })

  test('listen sees the Adapter as `this`', () => {
    new Adapter({
      runtime: Runtime.Node,
      listen() {
        expect(this).type.toBe<Adapter<Runtime.Node>>()
      }
    })
  })

  test('built-in adapters are runtime-specific', () => {
    expect(adapters.bun).type.toBe<Adapter<Runtime.Bun>>()
    expect(adapters.node).type.toBe<Adapter<Runtime.Node>>()
    expect(adapters.express).type.toBe<Adapter<Runtime.Express>>()
    expect(adapters.fastify).type.toBe<Adapter<Runtime.Fastify>>()
  })
})
