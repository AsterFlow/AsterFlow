import { describe, expect, test } from 'bun:test'
import { PassThrough } from 'stream'
import { UpgradeRegistry } from '../packages/adapter/src/controllers/UpgradeRegistry'
import { IncomingBody } from '../packages/request/src/utils/IncomingBody'

// Cobertura de funções: callbacks inline (listeners no-op, getters) chamados diretamente.
describe('core-runtime function coverage', () => {
  test('UpgradeRegistry exposes size, bunWebSocket and run() without a match', async () => {
    const registry = new UpgradeRegistry()
    expect(registry.size).toBe(0)
    expect(registry.bunWebSocket).toBeUndefined()
    registry.add(() => false)
    expect(registry.size).toBe(1)
    expect(await registry.run({} as never)).toBe(false)
    const ws = { message: () => undefined }
    registry.setBunWebSocket(ws)
    expect(registry.bunWebSocket).toBe(ws as never)
    expect(() => registry.setBunWebSocket(ws)).toThrow('already registered')
  })

  test('IncomingBody.drain swallows late errors on the message', () => {
    const message = new PassThrough()
    IncomingBody.drain(message as never, 4)
    expect(() => message.emit('error', new Error('late'))).not.toThrow()
  })
})
