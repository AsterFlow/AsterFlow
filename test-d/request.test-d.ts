import type { IncomingMessage } from 'node:http'
import {
  AsterRequest,
  createBunRequest,
  createNodeRequest,
  type Request,
  type RequestAbstract,
  type Runtime
} from '@asterflow/request'
import { describe, expect, test } from 'tstyche'

declare const nodeRaw: IncomingMessage
declare const bunRaw: globalThis.Request
declare const base: RequestAbstract

describe('AsterRequest', () => {
  test('constructor preserves the runtime and extension', () => {
    const request = new AsterRequest(nodeRaw, base)

    expect(request).type.toBeAssignableTo<AsterRequest<Runtime.Node>>()
    expect(request.getPathname()).type.toBe<string>()

    const extended = request.extend({ user: { id: 1 } })
    expect(extended.user).type.toBe<{ id: number }>()
    expect(extended.getPathname()).type.toBe<string>()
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
