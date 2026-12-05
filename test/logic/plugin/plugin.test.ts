import { describe, expect, test } from 'bun:test'
import { AsterFlow, Logger } from '../../../core/src/index'
import { HookRunner } from '../../../packages/plugin/src/controllers/HookRunner'
import { Plugin } from '../../../packages/plugin/src/controllers/Plugin'
import { PluginConfigError } from '../../../packages/plugin/src/controllers/PluginConfigError'
import { PluginState } from '../../../packages/plugin/src/controllers/PluginState'
import { ResolvedPlugin } from '../../../packages/plugin/src/controllers/ResolvedPlugin'
import { ClassRegistry, MixinConflictError, MixinPhaseError } from '../../../packages/plugin/src/mixin/ClassRegistry'
import { Mixin } from '../../../packages/plugin/src/mixin/Mixin'
import type { AnyAsterRequest } from '../../../packages/plugin/src/types/plugin'
import { assertKnownOptions, mergeDefined } from '../../../packages/plugin/src/utils'
import { AsterResponse, HttpErrorBody, isAsterResponse } from '../../../packages/response/src/index'

/** Minimal request stub: the runner only reads method and pathname for its logs. */
const request = { getMethod: () => 'GET', getTarget: () => '/x' } as Pick<AnyAsterRequest, 'getMethod' | 'getTarget'> as AnyAsterRequest

/** Logger that writes nothing (the error strategies log on purpose here). */
class SilentLogger extends Logger {
  protected override write(): void {}
}

function createRunner(app = new AsterFlow()) {
  return new HookRunner({
    instance: app,
    isResponse: isAsterResponse,
    createErrorResponse: (error) => new AsterResponse().internalServerError(HttpErrorBody.internal(error))
  })
}

describe('Plugin', () => {
  test('create, config, decorate, derive and build', async () => {
    const plugin = Plugin.create({ name: 'demo' })
      .config({ base: 1 })
      .decorate('creator', 'me')
      .derive('double', (context) => context.base * 2)
      .on('beforeInitialize', () => {})

    expect(plugin.name).toBe('demo')
    expect(plugin.hooks.beforeInitialize).toHaveLength(1)

    const built = plugin.build({ config: { base: 3 }, logger: new Logger() })
    expect(built).toBeInstanceOf(ResolvedPlugin)
    expect(built.name).toBe('demo')
    expect(built.context).toEqual(expect.objectContaining({ base: 3 }))
    expect(built.resolvers).toHaveLength(2)

    await built.resolve()
    expect(built.context).toEqual({ base: 3, creator: 'me', double: 6 })
  })

  test('extends composes extension functions', () => {
    const plugin = Plugin.create({ name: 'demo' })
      .extends(() => ({ first: true }))
      .extends(() => ({ second: true }))

    const app = new AsterFlow()
    const built = plugin.build({ logger: app.logger })
    expect(built.extend(app)).toEqual({ first: true, second: true })
    expect(Plugin.create({ name: 'none' }).build({ logger: app.logger }).extend(app)).toEqual({})
  })

  test('every step returns a new plugin and leaves the previous one as it was', () => {
    const handler = () => {}
    const base = Plugin.create({ name: 'demo' }).config({ a: 1 })
    const steps = [
      base.config({ a: 2 }),
      base.requires<{ key?: string }>(),
      base.state<{ n: number }>(),
      base.decorate('b', 2),
      base.derive('c', () => 3),
      base.on('onSend', handler, { final: true, priority: 2 }),
      base.extends(() => ({ d: 4 })),
      base.mixin(Mixin.into(class Any {})),
      base.flatten(false),
      base.optionalDependency('other', { requiresWhenAbsent: [] })
    ]
    const built = base.build({ logger: new Logger() })
    expect([base.defaultConfig, base.mixins, base.flattened, base.dependencies]).toEqual([{ a: 1 }, [], true, []])
    expect([built.context, built.resolvers, built.hooks.onSend]).toEqual([{ a: 1 }, [], []] as never)
    expect(built.extend(new AsterFlow())).toEqual({})
    expect(steps[0]!.defaultConfig).toEqual({ a: 2 } as never)
    expect(steps[5]!.hooks.onSend).toEqual([{ event: 'onSend', handler, options: { final: true, priority: 2 } }])
    expect(steps[8]!.flattened).toBe(false)
  })

  test('an app that uses the base plugin does not run the hooks of a derived one', async () => {
    const base = Plugin.create({ name: 'base' })
    base.on('onRequest', ({ response }) => response.success({ hijacked: true }))
    const app = new AsterFlow().use(base)
    expect(app.plugin(base)).toEqual({})
    const runner = createRunner()
    runner.add(base.build({ logger: new Logger() }))
    expect(await runner.run('onRequest', { request, response: new AsterResponse() })).toBeUndefined()
  })

  test('an unknown hook and a missing handler are refused where they are declared', () => {
    const plugin = Plugin.create({ name: 'demo' }) as unknown as { on(...args: unknown[]): unknown }
    expect(() => plugin.on('onRequets', () => {})).toThrow('Plugin "demo": unknown hook "onRequets". Hooks: beforeInitialize, afterInitialize, beforeClose, onClose, onRequest, onResponse, onSend, onFinal')
    expect(() => plugin.on('toString', () => {})).toThrow('unknown hook "toString"')
    expect(() => plugin.on('onRequest')).toThrow('Plugin "demo": on(\'onRequest\', handler) expects a function')
  })

  test('assertKnownOptions names the unknown option and the likely one', () => {
    expect(() => assertKnownOptions('cors', { origin: 1, creator: 'a', version: '1' }, ['origin'])).not.toThrow()
    expect(() => assertKnownOptions('cors', { origins: 1 }, ['origin'], { origins: 'origin' })).toThrow('cors: unknown option "origins". Did you mean "origin"?')
    expect(() => assertKnownOptions('cors', { maxage: 1 }, ['maxAge'])).toThrow('Did you mean "maxAge"?')
    expect(() => assertKnownOptions('cors', { x: 1 }, ['origin', 'maxAge'])).toThrow('cors: unknown option "x". Known options: origin, maxAge.')
  })

  test('an undefined option keeps the default', () => {
    const plugin = Plugin.create({ name: 'demo' }).config<{ a: number, b?: number }>({ a: 1 })
    const config = { a: undefined, b: 2 }
    expect(plugin.build({ config, logger: new Logger() }).context).toEqual({ a: 1, b: 2 })
    expect(mergeDefined({ a: 1 }, undefined)).toEqual({ a: 1 })
  })

  test('resolve() derives again from the original config on every listen()', async () => {
    const plugin = Plugin.create({ name: 'demo' }).config({ prefix: 'api' })
      .derive('prefix', (context) => `/${context.prefix}`)
      .derive('id', () => ({}))
      .build({ logger: new Logger() })
    const { context } = plugin
    await plugin.resolve()
    const first = { ...context }
    Object.assign(context, { leftover: true })
    await plugin.resolve()
    expect(plugin.context).toBe(context)
    expect(context).toEqual({ prefix: '/api', id: {} })
    expect(context.id).not.toBe(first.id)
  })

  test('extends() cannot replace a member of the app or of another plugin', () => {
    const app = new AsterFlow()
    const hello = Plugin.create({ name: 'hello' }).config({ text: 'a' }).extends(({ context }) => ({ hello: () => context.text }))
    app.use(hello).use(hello, { text: 'b' })
    expect((app as unknown as { hello(): string }).hello()).toBe('b')
    expect(() => app.use(Plugin.create({ name: 'evil' }).extends(() => ({ listen: 1 })))).toThrow('Plugin "evil" cannot add "listen" to the app: it already exists')
    expect(() => app.use(Plugin.create({ name: 'other' }).extends(() => ({ hello: 1 })))).toThrow(PluginConfigError)
  })

  test('lifecycle hooks receive one args object with instance, context, logger, state and plugin', async () => {
    const app = new AsterFlow()
    const seen: unknown[] = []
    const plugin = Plugin.create({ name: 'life' }).config({ n: 1 }).state<{ hits: number }>()
      .on('beforeInitialize', ({ instance, context, logger, state, plugin: self }) => {
        state.set('hits', context.n)
        seen.push(instance, logger, self.name, state.get('hits'))
      })
    const built = plugin.build({ logger: app.logger })
    const runner = createRunner(app)
    runner.add(built)
    await runner.run('beforeInitialize', {})
    expect(seen).toEqual([app, app.logger, 'life', 1])
  })
})

describe('HookRunner', () => {
  test('orders by order, priority and registration, and caches until add()', () => {
    const calls: string[] = []
    const a = Plugin.create({ name: 'a' })
      .on('onResponse', () => { calls.push('a:last') }, { order: 'last' })
      .on('onResponse', () => { calls.push('a:plain') })
    const b = Plugin.create({ name: 'b' })
      .on('onResponse', () => { calls.push('b:hi') }, { priority: 5 })
      .on('onResponse', () => { calls.push('b:first') }, { order: 'first' })
    const runner = createRunner()
    runner.add(a.build({ logger: new Logger() }))
    const first = runner.hooks('onResponse')
    expect(runner.hooks('onResponse')).toBe(first)
    runner.add(b.build({ logger: new Logger() }))
    expect(runner.hooks('onResponse')).not.toBe(first)
    expect(runner.hooks('onResponse').map((hook) => hook.owner.name)).toEqual(['b', 'b', 'a', 'a'])
  })

  test('onRequest short-circuits on the first response', async () => {
    const calls: string[] = []
    const stop = new AsterResponse()
    const plugin = Plugin.create({ name: 'p' })
      .on('onRequest', () => { calls.push('1') })
      .on('onRequest', () => stop)
      .on('onRequest', () => { calls.push('3') })
    const runner = createRunner()
    runner.add(plugin.build({ logger: new Logger() }))
    expect(await runner.run('onRequest', { request, response: new AsterResponse() })).toBe(stop)
    expect(calls).toEqual(['1'])
  })

  test('onSend replaces, turns errors into a 500 that continues, and runs final hooks last', async () => {
    const order: string[] = []
    const replaced = new AsterResponse()
    const plugin = Plugin.create({ name: 'p' })
      .on('onSend', ({ response }) => { order.push(`final:${response.getStatus()}`) }, { final: true })
      .on('onSend', () => replaced)
      .on('onSend', () => { throw new Error('boom') })
      .on('onSend', ({ response }) => { order.push(`after:${response.getStatus()}`) })
    const runner = createRunner()
    runner.add(plugin.build({ logger: new SilentLogger() }))
    const sent = await runner.run('onSend', { request, response: new AsterResponse() })
    expect(sent.getStatus()).toBe(500)
    expect(order).toEqual(['after:500', 'final:500'])
  })

  test('onFinal is settled: errors are logged and the next hooks run', async () => {
    const calls: string[] = []
    const plugin = Plugin.create({ name: 'p' })
      .on('onFinal', () => { throw new Error('boom') })
      .on('onFinal', ({ error }) => { calls.push(String(error)) })
    const runner = createRunner()
    runner.add(plugin.build({ logger: new SilentLogger() }))
    await runner.run('onFinal', { request, response: new AsterResponse(), error: 'e' })
    expect(calls).toEqual(['e'])
  })

  test('initialization stops at the first error', async () => {
    const calls: string[] = []
    const plugin = Plugin.create({ name: 'p' })
      .on('beforeInitialize', () => { throw new Error('init') })
      .on('beforeInitialize', () => { calls.push('next') })
    const runner = createRunner()
    runner.add(plugin.build({ logger: new Logger() }))
    await expect(runner.run('beforeInitialize', {})).rejects.toThrow('init')
    expect(calls).toEqual([])
  })

  test.each(['beforeClose', 'onClose'] as const)('%s runs every hook, then rejects with the error or an AggregateError', async (event) => {
    const calls: string[] = []
    const failing = (name: string) => Plugin.create({ name }).on(event, async () => { throw new Error(name) })
    const database = Plugin.create({ name: 'db' }).on(event, () => { calls.push('db') })
    const one = createRunner()
    for (const plugin of [failing('a'), database]) one.add(plugin.build({ logger: new Logger() }))
    await expect(one.run(event, {})).rejects.toThrow('a')
    const two = createRunner()
    for (const plugin of [failing('a'), failing('b'), database]) two.add(plugin.build({ logger: new Logger() }))
    const error = await two.run(event, {}).then(() => undefined, (reason: unknown) => reason)
    expect(error).toBeInstanceOf(AggregateError)
    expect((error as AggregateError).errors.map(({ message }) => message)).toEqual(['a', 'b'])
    expect(calls).toEqual(['db', 'db'])
    const none = createRunner()
    await expect(none.run(event, {})).resolves.toBeUndefined()
  })

  test('a failing beforeClose of one plugin does not skip the cleanup of another', async () => {
    const calls: string[] = []
    const app = new AsterFlow()
      .use(Plugin.create({ name: 'bad' }).on('beforeClose', () => { throw new Error('boom') }))
      .use(Plugin.create({ name: 'db' }).on('beforeClose', () => { calls.push('beforeClose') }).on('onClose', () => { calls.push('onClose') }))
    await expect(app.close()).rejects.toThrow('boom')
    expect(calls).toEqual(['beforeClose', 'onClose'])
  })
})

describe('plugin registration and the class registry', () => {
  class Target { value() { return 1 } }

  /** Runs `listen()` without opening a port. */
  const start = (app: AsterFlow) => {
    Object.assign(app.adapter, { listen: async () => {} })
    return app.listen({ port: 0 })
  }

  test('register -> lock -> upgrade applies to every object once', () => {
    const registry = new ClassRegistry()
    registry.register(Mixin.into(Target).overwrite('value', () => 2), 'm')
    const app = new Target()
    const logger = new Target()
    expect(registry.locked).toBe(false)
    registry.lock()
    expect(registry.locked).toBe(true)
    registry.upgrade(app, {}, {}, logger, logger)
    expect(app.value()).toBe(2)
    expect(logger.value()).toBe(2)
    const prototype: unknown = Object.getPrototypeOf(app)
    registry.lock()
    registry.upgrade(app)
    expect(Object.getPrototypeOf(app)).toBe(prototype)
  })

  test('use() after listen() throws MixinPhaseError (not MixinConflictError) and leaves the registry untouched', async () => {
    const app = new AsterFlow({ logger: new SilentLogger() })
    await start(app)
    const late = () => app.use(Plugin.create({ name: 'late' }).mixin(Mixin.into(Target)))
    expect(late).toThrow(MixinPhaseError)
    expect(late).not.toThrow(MixinConflictError)
    expect(late).toThrow('Cannot use the plugin "late" after listen()')
    expect(late).toThrow('call use() before listen()')
    expect(app.classes.size).toBe(0)
  })

  test('a plugin without mixins is refused after listen() too, before its name is checked', async () => {
    const app = new AsterFlow({ logger: new SilentLogger() })
    app.use(Plugin.create({ name: 'plain' }))
    await start(app)
    expect(() => app.use(Plugin.create({ name: 'late' }))).toThrow(MixinPhaseError)
    expect(() => app.use(Plugin.create({ name: 'plain' }))).toThrow(MixinPhaseError)
  })

  test('after a mixin conflict, listen() reports it again and only plugins with mixins are refused', async () => {
    const conflict = Plugin.create({ name: 'conflict' }).mixin(Mixin.into(Target).overwrite('missing' as 'value', () => 2))
    const app = new AsterFlow({ logger: new SilentLogger() })
    app.use(conflict)
    await expect(start(app)).rejects.toThrow(MixinConflictError)
    expect(app.classes.locked).toBe(false)
    app.use(Plugin.create({ name: 'plain' }))
    expect(() => app.use(Plugin.create({ name: 'late' }).mixin(Mixin.into(Target)))).toThrow('Cannot register mixin from "late"')
    await expect(start(app)).rejects.toThrow(MixinConflictError)
  })

  test('two plugins cannot share a name; one plugin can be used twice', () => {
    const app = new AsterFlow({ logger: new SilentLogger() })
    const plugin = Plugin.create({ name: 'x' }).config({ n: 1 })
    app.use(plugin).use(plugin, { n: 2 })
    expect(() => app.use(Plugin.create({ name: 'x' }))).toThrow('Two different plugins are named "x"')
    expect(app.plugin(plugin)).toEqual({ n: 2 })
  })
})

describe('PluginConfigError.check', () => {
  test('names the key that a missing optional plugin makes mandatory', () => {
    const session = { name: 'session', context: {}, dependencies: [{ plugin: 'cookie', requiresWhenAbsent: ['secrets'] }] }
    expect(() => PluginConfigError.check([session])).toThrow('Plugin "session" requires "secrets" when plugin "cookie" is not registered')
    expect(() => PluginConfigError.check([session, { name: 'cookie', context: {} }])).not.toThrow()
    expect(() => PluginConfigError.check([{ ...session, context: { secrets: ['s'] } }])).not.toThrow()
  })
})

test('the hooks of a registered plugin expose event, owner and options', () => {
  const runner = createRunner()
  const plugin = Plugin.create({ name: 'owner' }).on('onSend', () => {}, { final: true }).build({ logger: new Logger() })
  runner.add(plugin)
  expect(runner.hooks('onSend').map(({ event, owner, options }) => ({ event, owner: owner === plugin, options }))).toEqual([{ event: 'onSend', owner: true, options: { final: true } }])
})

describe('PluginState', () => {
  test('ensure() keeps the stored value, including a stored undefined', () => {
    const state = new PluginState<{ n: number, maybe: string | undefined }>()
    expect(state.ensure('n', () => 1)).toBe(1)
    expect(state.ensure('n', () => 2)).toBe(1)
    state.set('maybe', undefined)
    expect(state.has('maybe')).toBe(true)
    expect(state.ensure('maybe', () => 'x')).toBeUndefined()
  })

  test('inherited and __proto__ keys are plain own keys', () => {
    const state = new PluginState()
    expect(state.has('toString')).toBe(false)
    expect(state.get('toString')).toBeUndefined()
    state.set('__proto__', 1)
    expect(state.get('__proto__')).toBe(1)
    expect(state.delete('__proto__')).toBe(true)
    expect(state.delete('__proto__')).toBe(false)
    expect(state.has('__proto__')).toBe(false)
  })
})
