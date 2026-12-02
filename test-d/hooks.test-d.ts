import { AsterFlow } from 'asterflow'
import type { AnyAsterflow, AsterFlowInstance } from 'asterflow'
import { HookRunner, Plugin, PluginState } from '@asterflow/plugin'
import type { HookArgs, HookResult, InferPluginProps, PluginHookArgs, PluginLogger, RequestHookInput, ResolvedPlugin } from '@asterflow/plugin'
import type { AnyAsterRequest } from '@asterflow/request'
import type { HookDefinition } from '../packages/plugin/src/types/hooks'
import { AsterResponse } from '@asterflow/response'
import { Method } from '@asterflow/router'
import { describe, expect, test } from 'tstyche'

/** Plugin whose Props carry config, decorate, derive, state and an extension. */
const typed = Plugin.create({ name: 'typed' })
  .config({ base: 1, label: 'x' })
  .decorate('creator', 'me')
  .derive('double', (context) => context.base * 2)
  .state<{ hits: number }>()
  .extends(() => ({ hello: (): string => 'hi' }))

type Props = InferPluginProps<typeof typed>

describe('hook args keep the builder Props on every event', () => {
  test('lifecycle events: instance, context, state, logger, plugin', () => {
    typed
      .on('beforeInitialize', ({ instance, context, state, logger, plugin }) => {
        expect(context.base).type.toBe<number>()
        expect(context.creator).type.toBe<string>()
        expect(context.double).type.toBe<number>()
        expect(state).type.toBe<PluginState<{ hits: number }>>()
        expect(logger).type.toBe<PluginLogger>()
        expect(instance.hello()).type.toBe<string>()
        expect(plugin).type.toBe<ResolvedPlugin<Props>>()
      })
      .on('afterInitialize', ({ context }) => { expect(context.label).type.toBe<string>() })
      .on('beforeClose', ({ state }) => { expect(state.get('hits')).type.toBe<number | undefined>() })
      .on('onClose', ({ instance }) => { expect(instance.close).type.toBeCallableWith() })
  })

  test('request events: context/state plus request input', () => {
    typed
      .on('onRequest', ({ context, state, request, response, match }) => {
        expect(context.double).type.toBe<number>()
        expect(state.ensure('hits', () => 0)).type.toBe<number>()
        expect(request.getPathname()).type.toBe<string>()
        expect(match?.params).type.toBe<Record<string, unknown> | undefined>()
        return response
      })
      .on('onResponse', ({ context }) => { expect(context.base).type.toBe<number>() })
      .on('onSend', ({ context, response }) => {
        expect(context.creator).type.toBe<string>()
        return response
      }, { final: true })
      .on('onFinal', ({ error, state }) => {
        expect(error).type.toBe<unknown>()
        expect(state).type.toBe<PluginState<{ hits: number }>>()
      })
  })

  test('onSend args expose router; onFinal has error', () => {
    expect<PluginHookArgs<typeof typed, 'onSend'>>().type.toHaveProperty('router')
    expect<PluginHookArgs<typeof typed, 'onFinal'>>().type.toHaveProperty('error')
    expect<PluginHookArgs<typeof typed, 'onSend'>['context']['base']>().type.toBe<number>()
  })

  test('the config passed to use() is typed from the builder', () => {
    expect(new AsterFlow().use).type.toBeCallableWith(typed, { base: 2 })
    expect(new AsterFlow().use).type.not.toBeCallableWith(typed, { base: 'nope' })
  })
})

describe('hook results', () => {
  test('onRequest may return an AsterResponse or nothing', () => {
    expect<HookResult<'onRequest'>>().type.toBe<AsterResponse | void | Promise<AsterResponse | void>>()
    expect(typed.on).type.not.toBeCallableWith('onRequest', () => 'string')
  })

  test('lifecycle hooks return void', () => {
    expect<HookResult<'beforeInitialize'>>().type.toBe<void | Promise<void>>()
  })

  test('final is only accepted for onSend', () => {
    expect(typed.on).type.not.toBeCallableWith('onRequest', () => {}, { final: true })
  })
})

describe('HookDefinition preserves Props', () => {
  test('hooks stored on the plugin keep the typed handler', () => {
    const plugin = typed.on('onRequest', () => {})
    expect(plugin.hooks.onRequest).type.toBe<readonly HookDefinition<Props, 'onRequest'>[]>()
    type Def = (typeof plugin)['hooks']['onRequest'][number]
    expect<Def>().type.toBe<HookDefinition<Props, 'onRequest'>>()
    expect<Parameters<Def['handler']>[0]>().type.toBe<HookArgs<Props, 'onRequest'>>()
    expect<Parameters<Def['handler']>[0]['context']['double']>().type.toBe<number>()
  })
})

describe('no TS2589 with many plugins', () => {
  test('chaining many typed plugins on one app keeps every extension', () => {
    const make = <const N extends string>(name: N) => Plugin.create({ name })
      .config({ n: 0 })
      .state<{ c: number }>()
      .on('onRequest', ({ context, state }) => { state.set('c', context.n) })
      .on('beforeInitialize', ({ instance }) => { expect(instance).type.toBeAssignableTo<AnyAsterflow>() })
    const app = new AsterFlow()
      .use(make('p1')).use(make('p2')).use(make('p3')).use(make('p4')).use(make('p5'))
      .use(make('p6')).use(make('p7')).use(make('p8')).use(make('p9')).use(make('p10'))
      .use(make('p11')).use(make('p12')).use(make('p13')).use(make('p14')).use(make('p15'))
      .use(typed)
    expect(app.hello()).type.toBe<string>()
  })
})

describe('handlers are checked strictly (no bivariance at Plugin.on)', () => {
  test('a handler expecting incompatible args is rejected', () => {
    expect(typed.on).type.not.toBeCallableWith('onFinal', (args: { error: Error }) => { void args })
    expect(typed.on).type.not.toBeCallableWith('onRequest', (args: { context: { base: string } }) => { void args })
  })

  test('the positional lifecycle signature is rejected', () => {
    expect(typed.on).type.not.toBeCallableWith('beforeInitialize', (app: AnyAsterflow, context: object) => { void app; void context })
  })
})

describe('hook options and results per event', () => {
  test('final is rejected on every event except onSend', () => {
    expect(typed.on).type.toBeCallableWith('onSend', () => {}, { final: true })
    expect(typed.on).type.not.toBeCallableWith('onResponse', () => {}, { final: true })
    expect(typed.on).type.not.toBeCallableWith('onFinal', () => {}, { final: true })
    expect(typed.on).type.not.toBeCallableWith('beforeInitialize', () => {}, { final: true })
  })

  test('onRequest/onSend accept only an AsterResponse (or nothing) as result', () => {
    expect(typed.on).type.toBeCallableWith('onSend', () => new AsterResponse())
    expect(typed.on).type.not.toBeCallableWith('onSend', () => ({ status: 200 }))
    expect(typed.on).type.not.toBeCallableWith('onRequest', () => 42)
  })

  test('onResponse and lifecycle hooks must return void', () => {
    expect(typed.on).type.not.toBeCallableWith('onResponse', () => new AsterResponse())
    expect(typed.on).type.not.toBeCallableWith('beforeInitialize', () => new AsterResponse())
  })
})

describe('build() keeps the plugin Props', () => {
  test('build() returns ResolvedPlugin<Props> of the whole chain', () => {
    const chain = Plugin.create({ name: 'chain' })
      .config({ port: 1 })
      .decorate('tag', 'v')
      .derive('next', (context) => context.port + 1)
      .state<{ seen: boolean }>()
      .extends(() => ({ chained: (): boolean => true }))
      .on('afterInitialize', ({ instance, context, state }) => {
        expect(instance.chained()).type.toBe<boolean>()
        expect(context.port).type.toBe<number>()
        expect(context.tag).type.toBe<string>()
        expect(context.next).type.toBe<number>()
        expect(state).type.toBe<PluginState<{ seen: boolean }>>()
        expect(state.ensure('seen', () => false)).type.toBe<boolean>()
      })
    const resolved = chain.build({ logger: new AsterFlow().logger.child('chain') })
    expect(resolved).type.toBe<ResolvedPlugin<InferPluginProps<typeof chain>>>()
    expect(resolved.context.next).type.toBe<number>()
  })
})

describe('Props survive a long chain mixing hooks and builder methods', () => {
  test('10+ steps keep context, state and extension', () => {
    const long = Plugin.create({ name: 'long' })
      .config({ a: 1 })
      .on('onRequest', ({ context }) => { expect(context.a).type.toBe<number>() })
      .decorate('b', 'x')
      .on('onSend', ({ context }) => { expect(context.b).type.toBe<string>() })
      .derive('c', (context) => context.a + 1)
      .on('onFinal', ({ context }) => { expect(context.c).type.toBe<number>() })
      .state<{ n: number }>()
      .on('onResponse', ({ state }) => { expect(state.get('n')).type.toBe<number | undefined>() })
      .decorate('d', true)
      .derive('e', (context) => `${context.b}${context.c}`)
      .extends(() => ({ longExt: (): number => 1 }))
      .on('beforeInitialize', ({ context, instance, state }) => {
        expect(context.a).type.toBe<number>()
        expect(context.b).type.toBe<string>()
        expect(context.c).type.toBe<number>()
        expect(context.d).type.toBe<boolean>()
        expect(context.e).type.toBe<string>()
        expect(instance.longExt()).type.toBe<number>()
        expect(state).type.toBe<PluginState<{ n: number }>>()
      })
      .on('onClose', ({ context }) => { expect(context.e).type.toBe<string>() })

    const app = new AsterFlow().use(long).use(typed)
    expect(app.longExt()).type.toBe<number>()
    expect<IsFlatDef<typeof app>>().type.toBe<true>()
  })
})

/** Strict equality (tells a flat literal apart from `Omit<...> & {...}`). */
type StrictEqual<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type DefOf<App> = App extends AsterFlowInstance<infer Def> ? Def : never
type IsFlatDef<App> = StrictEqual<DefOf<App>, { drive: DefOf<App>['drive'], routes: DefOf<App>['routes'], extension: DefOf<App>['extension'] }>

describe('use() checks the declared plugin instance', () => {
  test('a plugin declaring an app with another extension is rejected', () => {
    const extended = new AsterFlow().use(typed)
    const needsTyped = Plugin.create<'needs', typeof extended>({ name: 'needs' })
      .on('beforeInitialize', ({ instance }) => { expect(instance.hello()).type.toBe<string>() })
    expect(extended.use).type.toBeCallableWith(needsTyped)
    expect(new AsterFlow().use).type.not.toBeCallableWith(needsTyped)
  })

  test('a plugin with the default instance is accepted by any app', () => {
    const route = new Method({ path: '/only-here' }).type(Method.GET).handler(({ response }) => response.success({ ok: true }))
    expect(new AsterFlow().controller(route).use).type.toBeCallableWith(typed, { base: 3 })
  })
})

declare const input: RequestHookInput
declare const request: AnyAsterRequest

describe('HookRunner is typed by event', () => {
  const runner = new HookRunner({
    instance: new AsterFlow(),
    isResponse: (value: unknown): value is AsterResponse => value instanceof AsterResponse,
    createErrorResponse: () => new AsterResponse()
  })
  test('run() resolves to the strategy result of each event', () => {
    expect(runner.run('onSend', input)).type.toBe<Promise<AsterResponse>>()
    expect(runner.run('onRequest', input)).type.toBe<Promise<AsterResponse | undefined>>()
    expect(runner.run('onFinal', { ...input, error: new Error('x') })).type.toBe<Promise<void>>()
    expect(runner.run('beforeInitialize', {})).type.toBe<Promise<void>>()
  })

  test('run() rejects a wrong input', () => {
    expect(runner.run).type.not.toBeCallableWith('onSend', {})
    expect(runner.run).type.not.toBeCallableWith('onSend', { request })
    expect(runner.run).type.not.toBeCallableWith('onRequest', { response: new AsterResponse() })
  })
})

describe('Plugin.on() narrows options and return types per event', () => {
  test('`final` is accepted on onSend only', () => {
    expect(typed.on).type.toBeCallableWith('onSend', () => undefined, { final: true })
    expect(typed.on).type.not.toBeCallableWith('onRequest', () => undefined, { final: true })
    expect(typed.on).type.not.toBeCallableWith('onFinal', () => undefined, { final: true })
    expect(typed.on).type.not.toBeCallableWith('beforeInitialize', () => undefined, { final: true })
  })

  test('a handler must return the result type of its event', () => {
    expect(typed.on).type.toBeCallableWith('onRequest', () => new AsterResponse())
    expect(typed.on).type.not.toBeCallableWith('onRequest', () => 'response')
    expect(typed.on).type.not.toBeCallableWith('onSend', () => 42)
    expect(typed.on).type.not.toBeCallableWith('onFinal', () => 'done')
    expect(typed.on).type.not.toBeCallableWith('onFinal', async () => new AsterResponse())
    expect(typed.on).type.not.toBeCallableWith('beforeInitialize', async () => 1)
  })
})
