import { AsterFlow } from 'asterflow'
import { Mixin, Plugin } from '@asterflow/plugin'
import type { AsterRequest } from '@asterflow/request'
import { AsterResponse, type HeaderLine, type ResponseLocals } from '@asterflow/response'
import { describe, expect, test } from 'tstyche'

declare const request: AsterRequest

interface StaticConfig { root: string, index: string, maxAge: number }

describe('Round 3 core APIs', () => {
  test('response.locals and header-line handles', () => {
    const response = new AsterResponse()
    expect(response.locals).type.toBe<ResponseLocals>()
    expect(response.addHeaderLine('Set-Cookie', 'a=1')).type.toBe<HeaderLine>()
    expect(response.setCookie('a', '1', { path: '/' })).type.toBe<AsterResponse>()
  })

  test('request headers and per-call body limit', () => {
    expect(request.getHeaderAll('cookie')).type.toBe<string[]>()
    expect(request.getRawHeaders()).type.toBe<Array<[string, string]>>()
    expect(request.getBody({ maxBytes: 10 })).type.toBe<unknown>()
  })

  test('requires<R>().config<T>(defaults without R) needs no cast', () => {
    const plugin = Plugin.create({ name: 'static' }).requires<{ root: string }>().config<StaticConfig>({ index: 'index.html', maxAge: 0 })
    const app = new AsterFlow().use(plugin, { root: '/srv' })
    expect(app.plugin(plugin)).type.toBe<{ root: string, index: string, maxAge: number } | undefined>()
    expect(Plugin.create({ name: 'x' }).requires<{ root: string }>().config<StaticConfig>).type.not.toBeCallableWith({ index: 'i' })
  })

  test('plugin(instance) returns its context type', () => {
    const app = new AsterFlow()
    expect(app.plugin({ name: 'a', context: { n: 1 } })).type.toBe<{ n: number } | undefined>()
  })

  test('Mixin.context is typed by the plugin', () => {
    const plugin = Plugin.create({ name: 'p' }).config({ greeting: 'hi' })
    expect(Mixin.context(new AsterResponse(), plugin)).type.toBe<{ greeting: string } | undefined>()
  })

  test('plugin() overloads: Plugin, instance, registry name, any name', () => {
    const app = new AsterFlow()
    const plugin = Plugin.create({ name: 'q' }).config({ n: 1 })
    expect(app.plugin(plugin)).type.toBe<{ n: number } | undefined>()
    expect(app.plugin({ name: 'i', context: { s: 'x' } })).type.toBe<{ s: string } | undefined>()
    expect(app.plugin('anything')).type.toBe<Record<string, unknown> | undefined>()
  })

  test('optionalDependency accepts only optional context keys', () => {
    const plugin = Plugin.create({ name: 's' }).config<{ secrets?: string[], name: string }>({ name: 'n' })
    expect(plugin.optionalDependency).type.toBeCallableWith('cookie', { requiresWhenAbsent: ['secrets'] })
    expect(plugin.optionalDependency).type.not.toBeCallableWith('cookie', { requiresWhenAbsent: ['missing'] })
    expect(plugin.optionalDependency).type.not.toBeCallableWith('cookie', { requiresWhenAbsent: ['name'] })
  })

  test('response.committed', () => {
    expect(new AsterResponse().committed).type.toBe<boolean>()
  })
})
