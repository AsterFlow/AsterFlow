import { describe, expect, test } from 'bun:test'
import { UpgradeRegistry } from '../../../core/src/index'
import { HeaderMap } from '../../../packages/request/src/utils/HeaderMap'
import { ResponseStream } from '../../../packages/response/src/controllers/ResponseStream'
import { HttpErrorBody } from '../../../packages/response/src/utils/HttpErrorBody'

describe('rarely used helpers', () => {
  test('HeaderMap.flatten joins arrays, drops undefined and lowercases keys', () => {
    expect(HeaderMap.flatten({ 'X-A': ['1', '2'], b: undefined, c: 'v' })).toEqual({ 'x-a': '1, 2', c: 'v' })
  })

  test('HttpErrorBody statics', () => {
    expect(HttpErrorBody.label(599)).toBe('HTTP_599')
    expect(HttpErrorBody.internal('s').details).toEqual({ reason: 's' })
    expect(HttpErrorBody.create(400, 'C', 'm', { a: 1 })).toEqual({ error: 'BAD_REQUEST', code: 'C', message: 'm', details: { a: 1 } })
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
