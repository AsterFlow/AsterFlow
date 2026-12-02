import { beforeAll, describe, expect, test } from 'bun:test'
import { SECRET, StreamFailures, type FailureResult } from './fixtures/node-probes/stream-failures'
import { NodeProbe } from './helpers/node-probe'

const FAILED = { status: 500, cut: false, body: expect.stringContaining('"code":"INTERNAL_ERROR"') }
const TOO_LARGE = { status: 413, cut: false, body: expect.stringContaining('"code":"PAYLOAD_TOO_LARGE"') }

/** The contract: a source that fails before its first chunk is a 500, and one that fails later is a cut body. */
const EXPECTED = {
  'object-mode': FAILED,
  'number-chunk': FAILED,
  'null-chunk': FAILED,
  'throws-at-once': FAILED,
  'throws-later': FAILED,
  'missing-file': FAILED,
  'web-error': FAILED,
  'object-after-text': { status: 200, body: 'partial', cut: true },
  views: { status: 200, body: 'abc', cut: false },
  upload: { status: 200, body: '{"size":1000}', cut: false },
  'upload declared-too-large': TOO_LARGE,
  'upload chunked-too-large': TOO_LARGE
}

function check(name: string, result: FailureResult, runtime: 'bun' | 'node' = 'bun'): void {
  expect(result.rows).toEqual(EXPECTED)
  expect(result.released).toBe(true)
  // `Bun.serve`, and Fastify running on Bun, send the headers with the first chunk: the failure is still a 500.
  const waits = name === 'bun' || (name === 'fastify' && runtime === 'bun')
  expect(result.idleEvents).toBe(waits ? 'waiting' : 200)
  expect(result.failedEvents).toEqual(waits ? FAILED as never : { status: 200, body: '', cut: true })
  expect(result.logged.filter((message) => message.startsWith('A stream chunk must be text or bytes, received'))).toEqual([
    expect.stringContaining('received Object'), expect.stringContaining('received number'), expect.stringContaining('received null'), expect.stringContaining('received Object')
  ])
}

for (const name of ['bun', 'node', 'express', 'fastify'] as const) {
  test(`${name}: failing streams and uploads over the limit get the same answer`, async () => {
    check(name, await StreamFailures.run(name))
  })
}

for (const [runtime, names] of [['bun', ['bun', 'node', 'express', 'fastify']], ['node', ['node', 'express', 'fastify']]] as const) {
  describe.skipIf(runtime === 'node' && NodeProbe.skip)(`in production, bundled, on ${runtime}`, () => {
    let results: Record<string, FailureResult>
    beforeAll(async () => {
      const bundle = NodeProbe.bundle('test/fixtures/node-probes/stream-failures-probe.ts')
      results = await NodeProbe.run(runtime === 'node' ? NodeProbe.node! : process.execPath, bundle, { NODE_ENV: 'production' })
    }, 60_000)

    for (const name of names) {
      test(`${name}: the same answers, without the message of the error`, () => {
        check(name, results[name]!, runtime)
        expect(JSON.stringify(results[name]!.rows)).not.toContain(SECRET)
        expect(JSON.stringify(results[name]!.rows)).not.toContain('reason')
      })
    }
  })
}
