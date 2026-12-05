import { Method } from '@asterflow/router'
import { describe, expect, test } from 'bun:test'
import type { AddressInfo } from 'node:net'
import { AsterFlow, Logger } from '../../../core/src/index'
import { percentile, TraceCollector } from '../../../dev/trace/src/index'
import { on, nodeServer } from '../../helpers/runtime'

class QuietLogger extends Logger {
  protected override write(): void {}
}

describe('TraceCollector', () => {
  test('aggregates count, mean, p50, p99 and max', () => {
    const collector = new TraceCollector()
    for (let i = 1; i <= 100; i++) collector.record('handler', i)
    expect(collector.summary()).toEqual({ handler: { count: 100, mean: 50.5, p50: 50, p99: 99, max: 100 } })
    expect(JSON.parse(collector.dump())).toEqual(collector.summary())
  })

  test('ring buffer keeps the newest samples but counts every one', () => {
    const collector = new TraceCollector(2)
    collector.record('send', 5)
    collector.record('send', 1)
    collector.record('send', 3)
    const summary = collector.summary().send
    expect(summary).toEqual({ count: 3, mean: 3, p50: 1, p99: 3, max: 5 })
  })

  test('reset drops spans', () => {
    const collector = new TraceCollector()
    collector.record('match', 1)
    collector.reset()
    expect(collector.summary()).toEqual({})
  })
})

describe('trace helpers', () => {
  test('percentile clamps rank and handles empty input', () => {
    expect(percentile([1, 2, 3], 0)).toBe(1)
    expect(percentile([1, 2, 3], 100)).toBe(3)
    expect(percentile([], 50)).toBe(0)
  })

  test('time returns the value untouched and records a promise once it settles', async () => {
    const collector = new TraceCollector()
    expect(collector.time('match', () => 7)).toBe(7)
    expect(collector.summary().match?.count).toBe(1)

    const { promise, resolve } = Promise.withResolvers<string>()
    expect(collector.time('handler', () => promise)).toBe(promise)
    expect(collector.summary().handler).toBeUndefined()
    resolve('done')
    await promise
    expect(collector.summary().handler?.count).toBe(1)

    await expect(collector.time('handler', () => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
    expect(collector.summary().handler?.count).toBe(2)
  })
})

describe('trace plugin', () => {
  /** Serves one `GET`, with the tracer when given, and returns after the app closed. */
  async function request(path: '/hello' | '/fail', collector?: TraceCollector): Promise<{ status: number, body: unknown }> {
    const app = on(new AsterFlow({ logger: new QuietLogger() }), 'node')
      .controller(new Method({ path: '/hello' }).type(Method.GET).handler(({ response }) => response.success({ hello: true })))
      .controller(new Method({ path: '/fail' }).type(Method.GET).handler(async () => { throw new Error('boom') }))
    if (collector) app.use(collector.plugin())
    await app.listen({ port: 0, hostname: '127.0.0.1' })
    try {
      const { port } = nodeServer(app).address() as AddressInfo
      const res = await fetch(`http://127.0.0.1:${port}${path}`)
      return { status: res.status, body: await res.json() }
    } finally {
      await app.close()
    }
  }

  test('records each span once per request, and only in the app that used it', async () => {
    const collector = new TraceCollector()
    expect(await request('/hello', collector)).toEqual({ status: 200, body: { hello: true } })
    expect(await request('/hello')).toEqual({ status: 200, body: { hello: true } })

    const summary = collector.summary()
    expect(Object.keys(summary).sort()).toEqual(['handler', 'match', 'onFinal', 'onSend', 'send', 'total'])
    for (const { count } of Object.values(summary)) expect(count).toBe(1)
    for (const part of ['match', 'handler', 'onSend', 'send', 'onFinal']) expect(summary[part]!.max).toBeLessThanOrEqual(summary.total!.max)
  })

  test('a handler that rejects still records its span and the send of the fallback 500', async () => {
    const collector = new TraceCollector()
    expect((await request('/fail', collector)).status).toBe(500)

    const summary = collector.summary()
    for (const part of ['handler', 'send', 'total']) expect(summary[part]?.count).toBe(1)
  })
})
