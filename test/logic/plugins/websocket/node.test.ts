import { beforeAll, describe, expect, test } from 'bun:test'
import { NodeProbe } from '../../../helpers/node-probe'

interface ProbeResult {
  drain: { statuses: string[], drains: number[], drainsWhilePaused: number, received: number }
  reset: { opened: number, size: number }
  shutdown: { ignoring: string, pending: string, late: string, size: number, elapsed: number }
  oversized: { code: number, errors: string[], closes: number[], log: string[] }
}

describe.skipIf(NodeProbe.skip)('websocket on real Node', () => {
  let result: ProbeResult
  beforeAll(async () => {
    result = await NodeProbe.run<ProbeResult>(NodeProbe.node!, NodeProbe.bundle('test/fixtures/node-probes/websocket.ts'))
  }, 60_000)

  test('a paused client makes send() queue; route.drain fires after it resumes', () => {
    const { statuses, drains, drainsWhilePaused, received } = result.drain
    expect(statuses.at(-1)).toBe('queued')
    expect(statuses.slice(0, -1).every((status) => status === 'sent')).toBe(true)
    expect(drainsWhilePaused).toBe(0)
    expect(drains).toEqual([0])
    expect(received).toBe(statuses.length)
  })

  test('a client reset during an asynchronous upgrade hook neither crashes the process nor opens a connection', () => {
    expect(result.reset).toEqual({ opened: 0, size: 0 })
  })

  test('close() refuses pending and late handshakes and does not wait for a peer that ignores the close', () => {
    const { elapsed, ...shutdown } = result.shutdown
    expect(shutdown).toEqual({ ignoring: 'HTTP/1.1 101', pending: 'HTTP/1.1 503', late: 'HTTP/1.1 503', size: 0 })
    // `closeTimeout` is 300 ms; the grace period of the adapter is much longer.
    expect(elapsed).toBeGreaterThanOrEqual(290)
    expect(elapsed).toBeLessThan(3_000)
  })

  test('a frame over the limit closes with 1009, reaches route.error and is not logged as an error', () => {
    expect(result.oversized).toEqual({ code: 1009, errors: ['Max payload size exceeded'], closes: [1006], log: ['debug: WebSocket client error'] })
  })
})
