import { Plugin, type AnyAsterRequest as PluginAnyRequest, type HookArgs, type HookRoute, type OnFinalArgs, type OnSendArgs, type Runtime as PluginRuntime } from '@asterflow/plugin'
import type { AnyAsterRequest, AsterRequest, BodyState, Runtime as RequestRuntime } from '@asterflow/request'
import type { Runtime } from '@asterflow/adapter'
import { Method, type PluginContexts } from '@asterflow/router'
import { AsterFlow } from 'asterflow'
import { describe, expect, test } from 'tstyche'

declare module '@asterflow/request' {
  interface RequestLocals {
    userId?: string
  }
}

describe('plugin-facing core types', () => {
  test('AnyAsterRequest is the hook request type, exported by request and plugin', () => {
    expect<AnyAsterRequest>().type.toBe<AsterRequest<Runtime>>()
    expect<PluginAnyRequest>().type.toBe<AnyAsterRequest>()
    expect<HookArgs<AsterFlow>['request']>().type.toBe<AnyAsterRequest>()
  })

  test('handler plugins argument includes the augmentable PluginContexts', () => {
    new Method({ path: '/ctx' }).handler(({ plugins, response }) => {
      expect(plugins).type.toBeAssignableTo<PluginContexts>()
      // Sem augmentation: `Record<string, unknown>`; com ela, só as chaves declaradas.
      expect(plugins).type.toBe<Record<string, unknown>>()
      return response.success('ok')
    })
  })

  test('Runtime is re-exported by request and plugin', () => {
    expect<RequestRuntime>().type.toBe<Runtime>()
    expect<PluginRuntime>().type.toBe<Runtime>()
  })

  test('hook args: request is AsterRequest<Runtime>, router exposes extensions, onFinal has error', () => {
    expect<OnSendArgs['request']>().type.toBe<AsterRequest<Runtime>>()
    expect<OnSendArgs['router']>().type.toBe<HookRoute | undefined>()
    expect<HookRoute['route']['extensions']['rawBody']>().type.toBe<boolean | undefined>()
    expect<OnFinalArgs['error']>().type.toBe<unknown>()
  })

  test('request.locals is augmentable and bodyState is typed', () => {
    expect<AsterRequest['locals']['userId']>().type.toBe<string | undefined>()
    expect<AsterRequest['bodyState']>().type.toBe<BodyState>()
  })

  test('on() accepts ordering options', () => {
    expect(Plugin.create({ name: 'p' }).on('onSend', () => undefined, { order: 'first', priority: 2, final: true })).type.not.toRaiseError()
    expect(Plugin.create({ name: 'p' }).on('onFinal', ({ error }) => { void error })).type.not.toRaiseError()
  })

  test('requires() makes the config argument mandatory', () => {
    const secret = Plugin.create({ name: 'secret' }).config({ ttl: 1 }).requires<{ secret: string }>()
    const optional = Plugin.create({ name: 'optional' }).config({ ttl: 1 })
    expect(new AsterFlow().use(secret, { secret: 's' })).type.not.toRaiseError()
    // @ts-expect-error - `secret` não tem default: a config é obrigatória.
    new AsterFlow().use(secret)
    // @ts-expect-error - falta `secret`.
    new AsterFlow().use(secret, { ttl: 2 })
    expect(new AsterFlow().use(optional)).type.not.toRaiseError()
  })

  test('app.plugin(plugin) is typed; handler plugins argument is typed', () => {
    const jwt = Plugin.create({ name: 'jwt' }).config({ secret: 'x' })
    const app = new AsterFlow().use(jwt)
    expect(app.plugin(jwt)).type.toBe<{ secret: string } | undefined>()
    expect(app.plugin('jwt')).type.toBe<Record<string, unknown> | undefined>()
    expect(app.findRoute('GET', '/')?.path).type.toBe<string | undefined>()
    new Method({ path: '/x' }).handler(({ plugins, response }) => {
      expect(plugins).type.toBe<Record<string, unknown>>()
      return response.success('x')
    })
  })
})
