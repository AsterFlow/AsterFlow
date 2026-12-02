import { TRACE_ENABLED, tracer, traceSpan } from '@asterflow/adapter'
import { percentile, TraceCollector } from '../packages/adapter/src/utils/trace'
import { describe, expect, test } from 'bun:test'

describe('TraceCollector', () => {
  test('aggregates count, mean, p50, p99 and max', () => {
    const collector = new TraceCollector()
    for (let i = 1; i <= 100; i++) collector.record('handler', i)
    expect(collector.summary()).toEqual({ handler: { count: 100, mean: 50.5, p50: 50, p99: 99, max: 100 } })
    expect(JSON.parse(collector.dump())).toEqual(collector.summary())
  })

  test('ring buffer keeps the newest samples but counts every one', () => {
    const collector = new TraceCollector(2)
    collector.record('write', 5)
    collector.record('write', 1)
    collector.record('write', 3)
    const summary = collector.summary().write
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

  test('traceSpan records on the shared tracer and returns the end timestamp', () => {
    tracer.reset()
    const start = performance.now()
    const end = traceSpan('onSend', start)
    expect(end).toBeGreaterThanOrEqual(start)
    expect(tracer.summary().onSend?.count).toBe(1)
    tracer.reset()
  })

  test('tracing is off unless ASTERFLOW_TRACE=1', () => {
    expect(TRACE_ENABLED).toBe(process.env.ASTERFLOW_TRACE === '1')
  })
})
