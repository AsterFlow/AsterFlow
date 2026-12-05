import { Plugin, PluginState } from '@asterflow/plugin'
import type { HookHandler, LifecycleHookEvent, PluginProps } from '@asterflow/plugin'
import { AsterRequest } from '@asterflow/request'
import type { RequestAbstract } from '@asterflow/request'
import { describe, expect, test } from 'tstyche'

describe('lifecycle hooks receive one args object with a required state', () => {
  test('every lifecycle handler takes a single args object carrying state', () => {
    expect<Parameters<HookHandler<PluginProps, LifecycleHookEvent>>[0]['state']>().type.toBe<PluginState<Record<string, unknown>>>()
  })

  test('positional lifecycle handlers are rejected', () => {
    type PositionalHandler = (app: number, context: string) => void
    expect(Plugin.create({ name: 'p' }).on).type.not.toBeCallableWith('beforeInitialize', {} as PositionalHandler)
  })

  test('plugin.on lifecycle handlers receive a required state', () => {
    Plugin.create({ name: 'p' }).on('beforeInitialize', ({ state }) => {
      expect(state).type.toBe<PluginState>()
    })
  })
})

describe('request protocol and drain options', () => {
  test('getProtocol is optional on RequestAbstract; getDrainOptions is typed', () => {
    expect<RequestAbstract['getProtocol']>().type.toBe<(() => 'http' | 'https') | undefined>()
    expect(({} as AsterRequest).getDrainOptions()).type.toBe<{ cap?: number, timeoutMs?: number }>()
  })
})
