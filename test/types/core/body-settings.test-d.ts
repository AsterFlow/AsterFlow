import { describe, expect, test } from 'tstyche'
import { AsterFlow } from '../../../core/src/index'
import type { AsterRequest } from '../../../packages/request/src/index'

describe('per-app body drain and trustProxy', () => {
  test('AsterFlowOptions accepts body and trustProxy', () => {
    expect(new AsterFlow({ trustProxy: true, body: { drainCap: 0, drainTimeoutMs: 100 } })).type.not.toBe<never>()
    expect(new AsterFlow({ body: {} })).type.not.toBe<never>()
    expect(AsterFlow).type.not.toBeConstructableWith({ trustProxy: 'yes' })
  })

  test('AsterRequest exposes the per-request settings', () => {
    const request = {} as AsterRequest
    expect(request.limits?.trustProxy).type.toBe<boolean | undefined>()
    expect(request.limits?.drainCap).type.toBe<number | undefined>()
    expect(request.limits?.drainTimeoutMs).type.toBe<number | undefined>()
  })
})
