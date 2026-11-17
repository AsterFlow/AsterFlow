import type { AnyAsterflow } from 'asterflow'
import { Plugin, PluginState } from '@asterflow/plugin'
import type { PluginHooks, PluginLogger, StateLifecycleHook } from '@asterflow/plugin'
import { AsterRequest } from '@asterflow/request'
import type { RequestAbstract } from '@asterflow/request'
import { describe, expect, test } from 'tstyche'

type Hooks = PluginHooks<AnyAsterflow, Record<string, unknown>>
declare const hooks: Hooks
declare const app: Parameters<NonNullable<Hooks['beforeInitialize']>[number]>[0]
declare const logger: PluginLogger

describe('round 20: lifecycle state is non-optional, 3-arg calls still compile', () => {
  test('beforeInitialize: Parameters<> sees a required state; direct calls accept 3 or 4 args', () => {
    expect<Parameters<NonNullable<Hooks['beforeInitialize']>[number]>[3]>().type.toBe<PluginState<Record<string, unknown>>>()
    const hook = hooks.beforeInitialize![0]!
    expect(hook).type.toBeCallableWith(app, {}, logger)
    expect(hook).type.toBeCallableWith(app, {}, logger, new PluginState())
    expect(hook).type.not.toBeCallableWith(app, {}, logger, 'state')
  })

  test('afterInitialize: Parameters<> sees a required state; direct calls accept 3 or 4 args', () => {
    expect<Parameters<NonNullable<Hooks['afterInitialize']>[number]>[3]>().type.toBe<PluginState<Record<string, unknown>>>()
    const hook = hooks.afterInitialize![0]!
    expect(hook).type.toBeCallableWith(app, {}, logger)
    expect(hook).type.toBeCallableWith(app, {}, logger, new PluginState())
    expect(hook).type.not.toBeCallableWith(app, {}, logger, 'state')
  })

  test('beforeClose: Parameters<> sees a required state; direct calls accept 3 or 4 args', () => {
    expect<Parameters<NonNullable<Hooks['beforeClose']>[number]>[3]>().type.toBe<PluginState<Record<string, unknown>>>()
    const hook = hooks.beforeClose![0]!
    expect(hook).type.toBeCallableWith(app, {}, logger)
    expect(hook).type.toBeCallableWith(app, {}, logger, new PluginState())
    expect(hook).type.not.toBeCallableWith(app, {}, logger, 'state')
  })

  test('onClose: Parameters<> sees a required state; direct calls accept 3 or 4 args', () => {
    expect<Parameters<NonNullable<Hooks['onClose']>[number]>[3]>().type.toBe<PluginState<Record<string, unknown>>>()
    const hook = hooks.onClose![0]!
    expect(hook).type.toBeCallableWith(app, {}, logger)
    expect(hook).type.toBeCallableWith(app, {}, logger, new PluginState())
    expect(hook).type.not.toBeCallableWith(app, {}, logger, 'state')
  })

  test('plugin.on lifecycle handlers receive a required state', () => {
    Plugin.create({ name: 'p' }).on('beforeInitialize', (_app, _context, _logger, state) => {
      expect(state).type.toBe<PluginState>()
    })
  })

  test('StateLifecycleHook is exported', () => {
    expect<StateLifecycleHook<[number, string, boolean, PluginState]>>().type.toBeCallableWith(1, 'a', true)
  })
})

describe('round 20: request protocol and drain options', () => {
  test('getProtocol is optional on RequestAbstract; getDrainOptions is typed', () => {
    expect<RequestAbstract['getProtocol']>().type.toBe<(() => 'http' | 'https') | undefined>()
    expect(({} as AsterRequest).getDrainOptions()).type.toBe<{ cap?: number, timeoutMs?: number }>()
  })
})
