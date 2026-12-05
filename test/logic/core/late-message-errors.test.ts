import { describe, expect, test } from 'bun:test'
import { PassThrough } from 'stream'
import { UpgradeRegistry } from '../../../core/src/index'
import { IncomingBody } from '../../../core/src/runtime/IncomingBody'

describe('late events and empty registries', () => {
  test('UpgradeRegistry exposes size, socket and run() without a match', async () => {
    const registry = new UpgradeRegistry()
    expect(registry.size).toBe(0)
    expect(registry.socket).toBeUndefined()
    registry.add(() => false)
    expect(registry.size).toBe(1)
    expect(await registry.run({} as never)).toBe(false)
    const ws = { message: () => undefined }
    registry.set(ws)
    expect(registry.socket).toBe(ws as never)
    expect(() => registry.set(ws)).not.toThrow()
  })

  test('IncomingBody.drain swallows late errors on the message', () => {
    const message = new PassThrough()
    IncomingBody.drain(message as never, { cap: 4 })
    expect(() => message.emit('error', new Error('late'))).not.toThrow()
  })
})
