import { AsterFlow } from 'asterflow'
import { Plugin, PluginState } from '@asterflow/plugin'
import { AsterResponse, FileBody } from '@asterflow/response'
import { describe, expect, test } from 'tstyche'

declare const body: FileBody

describe('Round 4 core APIs (round 17)', () => {
  test('instance.plugin in hook args, per overload', () => {
    const jwt = Plugin.create({ name: 'jwt' }).config({ secret: 's' })
    Plugin.create({ name: 'reader' }).on('onRequest', ({ instance, state }) => {
      expect(instance.plugin(jwt)).type.toBe<{ secret: string } | undefined>()
      expect(instance.plugin({ name: 'i', context: { n: 1 } })).type.toBe<{ n: number } | undefined>()
      expect(instance.plugin('anything')).type.toBe<Record<string, unknown> | undefined>()
      expect(state).type.toBe<PluginState>()
    })
  })

  test('optionalDependency keys are narrowed to optional context keys', () => {
    const plugin = Plugin.create({ name: 's' }).config<{ secrets?: string[], ttl?: number, name: string }>({ name: 'n' })
    expect(plugin.optionalDependency).type.toBeCallableWith('cookie', { requiresWhenAbsent: ['secrets', 'ttl'] })
    expect(plugin.optionalDependency).type.not.toBeCallableWith('cookie', { requiresWhenAbsent: ['name'] })
  })

  test('PluginState without a schema infers the value type', () => {
    const state = new PluginState()
    expect(state.ensure('n', () => 1)).type.toBe<number>()
    expect(state.set('s', 'x')).type.toBe<'x'>()
    expect(state.get('d')).type.toBe<unknown>()
  })

  test('Plugin.state<S>() types args.state and the lifecycle state (required)', () => {
    Plugin.create({ name: 'typed' })
      .state<{ hits: number }>()
      .state<{ boot: Date }>()
      .on('beforeInitialize', (_app, _ctx, _logger, slot) => {
        expect(slot).type.toBe<PluginState<{ hits: number, boot: Date }>>()
        expect(slot.get('boot')).type.toBe<Date | undefined>()
        expect(slot.set).type.not.toBeCallableWith('boot', 'not a date')
        expect(slot.get).type.not.toBeCallableWith('missing')
      })
      .on('onRequest', ({ state }) => {
        expect(state.get('hits')).type.toBe<number | undefined>()
        expect(state.ensure('hits', () => 0)).type.toBe<number>()
        expect(state.set).type.not.toBeCallableWith('hits', 'x')
      })
  })

  test('replaceCookie extends context.cookies like setCookie', () => {
    const response = new AsterResponse().replaceCookie('a', '1')
    expect(response.context.cookies).type.toBe<{ a: '1' }>()
  })

  test('response.file accepts bytes or a FileBody', () => {
    const response = new AsterResponse()
    expect(response.file).type.toBeCallableWith(body)
    expect(response.file).type.toBeCallableWith(body, 'text/plain')
    expect(response.file).type.toBeCallableWith(new Uint8Array())
    expect(response.file).type.not.toBeCallableWith('path.txt')
  })

  test('AsterFlow is still constructible', () => {
    expect(new AsterFlow()).type.not.toBe<never>()
  })
})
