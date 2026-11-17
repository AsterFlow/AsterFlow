import { describe, expect, test } from 'bun:test'
import { createServer } from 'http'
import { UpgradeRegistry } from '../packages/adapter/src/controllers/UpgradeRegistry'
import { AdapterErrors } from '../packages/adapter/src/utils/errorHandler'
import { NodeServer } from '../packages/adapter/src/utils/NodeServer'
import { HeaderMap } from '../packages/request/src/utils/headers'
import { ResponseStream } from '../packages/response/src/controllers/ResponseStream'
import { HttpErrorBody, errorBody } from '../packages/response/src/utils/errorBody'

// Cobertura de funções: cada ramo listado na revisão (round 4) é chamado diretamente.
describe('core-runtime function coverage (round 4)', () => {
  test('HeaderMap.flatten joins arrays, drops undefined and lowercases keys', () => {
    expect(HeaderMap.flatten({ 'X-A': ['1', '2'], b: undefined, c: 'v' })).toEqual({ 'x-a': '1, 2', c: 'v' })
  })

  test('AdapterErrors statics', async () => {
    const wrapped = AdapterErrors.toError('boom')
    expect(wrapped.message).toBe('boom')
    expect(wrapped.cause).toBe('boom')
    const err = new Error('x')
    expect(AdapterErrors.toError(err)).toBe(err)
    expect(AdapterErrors.bare().status).toBe(500)
    expect(AdapterErrors.missingHandler()).toBeDefined()
  })

  test('HttpErrorBody statics and the deprecated errorBody()', () => {
    expect(HttpErrorBody.label(599)).toBe('HTTP_599')
    expect(HttpErrorBody.internal('s').details).toEqual({ reason: 's' })
    expect(errorBody(400, 'C', 'm', { a: 1 })).toEqual(HttpErrorBody.create(400, 'C', 'm', { a: 1 }))
  })

  test('UpgradeRegistry unsubscribers are idempotent', () => {
    const registry = new UpgradeRegistry()
    let calls = 0
    const off = registry.onChange(() => { calls++ })
    const remove = registry.add(() => false)
    remove()
    remove()
    expect(calls).toBe(2)
    expect(off() as unknown).toBe(true)
    expect(off() as unknown).toBe(false)
  })

  test('NodeServer.closeServer resolves when not running and rejects other errors', async () => {
    await NodeServer.closeServer(createServer())
    const failing = { close: (cb: (err: Error & { code?: string }) => void) => cb(Object.assign(new Error('nope'), { code: 'EOTHER' })) }
    await expect(NodeServer.closeServer(failing as never)).rejects.toThrow('nope')
  })

  test('ResponseStream.toWeb cancel returns the iterator', async () => {
    let returned = false
    const iterable = {
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.resolve({ value: 'a', done: false }),
        return: () => { returned = true; return Promise.resolve({ value: undefined, done: true }) }
      })
    }
    const stream = ResponseStream.toWeb(iterable as never) as ReadableStream<Uint8Array>
    await stream.getReader().cancel('stop')
    expect(returned).toBe(true)
  })
})
