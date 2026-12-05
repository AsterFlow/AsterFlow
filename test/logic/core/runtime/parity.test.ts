import { beforeAll, describe, expect, test } from 'bun:test'
import { AdapterMatrix, type MatrixAdapter, type MatrixRow } from '../../../fixtures/node-probes/adapter-matrix'
import type { LifecycleResult } from '../../../fixtures/node-probes/adapter-lifecycle'
import { NodeProbe } from '../../../helpers/node-probe'

const JSON_TYPE = 'application/json'

/** The contract: the same request gets the same answer on Bun and Node. */
const EXPECTED: Record<string, Partial<MatrixRow>> = {
  json: { status: 200, body: { type: 'object', value: { a: 1 } } },
  jsonSuffix: { status: 200, body: { type: 'object', value: { a: 1 } } },
  form: { status: 200, body: { type: 'object', value: { a: '1', b: '2' } } },
  text: { status: 200, body: { type: 'string', value: 'hello' } },
  badType: { status: 200, body: { type: 'string', value: 'raw' } },
  untyped: { status: 200, body: { type: 'string', value: 'raw' } },
  malformed: { status: 400, type: JSON_TYPE, body: expect.objectContaining({ error: 'BAD_REQUEST', code: 'INVALID_BODY' }) },
  tooLarge: { status: 413, type: JSON_TYPE, body: expect.objectContaining({ code: 'PAYLOAD_TOO_LARGE', details: { limit: 1024 * 1024 } }) },
  atLimit: { status: 200 },
  signup: { status: 201, body: '' },
  invalid: { status: 422, body: expect.objectContaining({ code: 'VALIDATION_FAILED', details: { issues: [expect.objectContaining({ path: ['password'], code: 'invalid_type' })] } }) },
  silent: { status: 200, body: '' },
  nothing: { status: 200, body: '' },
  guarded: { status: 401, body: { by: 'middleware' } },
  own: { status: 202, body: { own: true } },
  thrown: { status: 403, body: { thrown: true } },
  missing: { status: 404, body: expect.objectContaining({ code: 'ROUTE_NOT_FOUND' }) }
}

describe('the same request gets the same answer', () => {
  for (const name of ['bun', 'node'] as const satisfies readonly MatrixAdapter[]) {
    test(`${name} adapter, under Bun`, async () => {
      expect(await AdapterMatrix.run(name)).toMatchObject(EXPECTED)
    })
  }

  for (const name of ['bun', 'node'] as const) {
    test(`an undecodable path reaches the app on ${name}`, async () => {
      const { port, close } = await AdapterMatrix.listen(name)
      const raw = await AdapterMatrix.raw(port, '/%').finally(close)
      expect(raw).toStartWith('HTTP/1.1 404')
      expect(raw).toContain('ROUTE_NOT_FOUND')
    })
  }
})

describe.skipIf(NodeProbe.skip)('on real Node', () => {
  let result: LifecycleResult
  beforeAll(async () => {
    result = await NodeProbe.run(NodeProbe.node!, NodeProbe.bundle('test/fixtures/node-probes/adapter-lifecycle.ts'))
  }, 60_000)

  test('a plain app picks Node.js by itself', () => {
    expect(result.runtime).toBe('node')
  })

  test('the same request gets the same answer', () => {
    expect(result.matrix).toMatchObject(EXPECTED)
  })

  test('a client reset during a pending upgrade does not stop the process', () => {
    expect(result).toMatchObject({ upgraded: true, afterReset: 200 })
  })

  test('close() waits for the request in flight, not for its keep-alive connection', () => {
    const { closeMs, connection, busyCloseMs } = result
    expect(connection).toBe('close')
    expect(closeMs).toBeLessThan(1500)
    expect(busyCloseMs).toBeLessThan(1500)
  })
})
