import type { IncomingMessage } from 'node:http'
import { AsterRequest, type Request, type RequestAbstract, type Runtime } from '@asterflow/request'
import { describe, expect, test } from 'tstyche'
import { request as createBunRequest } from '../../../core/src/runtime/bun'
import { request as createNodeRequest } from '../../../core/src/runtime/node'

declare const nodeRaw: IncomingMessage
declare const bunRaw: globalThis.Request
declare const base: RequestAbstract

describe('AsterRequest', () => {
  test('constructor preserves the runtime and extension', () => {
    const request = new AsterRequest(nodeRaw, base)

    expect(request).type.toBeAssignableTo<AsterRequest<Runtime.Node>>()
    expect(request.getTarget()).type.toBe<string>()

    const extended = request.extend({ user: { id: 1 } })
    expect(extended.user).type.toBe<{ id: number }>()
    expect(extended.getTarget()).type.toBe<string>()
  })

  test('Request type exposes the extension', () => {
    type Extended = Request<Runtime.Node, { user: { id: number } }>

    expect<Extended['user']>().type.toBe<{ id: number }>()
    expect<Extended['getBody']>().type.toBeCallableWith()
  })
})

describe('adapter factories', () => {
  test('return the adapter-specific request type', () => {
    expect(createBunRequest(bunRaw)).type.toBeAssignableTo<AsterRequest<Runtime.Bun>>()
    expect(createNodeRequest(nodeRaw)).type.toBeAssignableTo<AsterRequest<Runtime.Node>>()
  })
})
