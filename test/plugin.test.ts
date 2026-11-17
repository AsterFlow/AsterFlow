import { describe, expect, test } from 'bun:test'
import { AsterFlow } from '../core/src/index'
import { Plugin } from '../packages/plugin/src/controllers/Plugin'

describe('Plugin', () => {
  test('create, config, decorate, derive and build', async () => {
    const plugin = Plugin.create({ name: 'demo' })
      .config({ base: 1 })
      .decorate('creator', 'me')
      .derive('double', (context) => context.base * 2)
      .on('beforeInitialize', () => {})

    expect(plugin.name).toBe('demo')
    expect(plugin.hooks.beforeInitialize).toHaveLength(1)

    const built = plugin.build({ base: 3 })
    expect(built.name).toBe('demo')
    expect(built.context).toEqual(expect.objectContaining({ base: 3 }))
    expect(built.resolvers).toHaveLength(2)

    const decorated = await built.resolvers[0]!({})
    expect(decorated).toEqual({ creator: 'me' })

    const derived = await built.resolvers[1]!({ base: 3 })
    expect(derived).toEqual({ double: 6 })
  })

  test('extends composes extension functions', () => {
    const plugin = Plugin.create({ name: 'demo' })
      .extends(() => ({ first: true }))
      .extends(() => ({ second: true }))

    const built = plugin.build(undefined)
    const app = new AsterFlow()
    const extension = built._extensionFn?.(app, built.context, app.logger)
    expect(extension).toEqual({ first: true, second: true })
  })

  test('on registers response hooks and returns this', () => {
    const plugin = Plugin.create({ name: 'demo' })
    const result = plugin.on('onResponse', () => {})
    expect(result).toBe(plugin)
    expect(plugin.hooks.onResponse).toHaveLength(1)
  })

  test('building more on a plugin does not change an earlier build()', () => {
    const plugin = Plugin.create({ name: 'demo' }).decorate('a', 1)
    const built = plugin.build()

    plugin.decorate('b', 2).on('onRequest', () => {})

    expect(built.resolvers).toHaveLength(1)
    expect(built.hooks.onRequest).toBeUndefined()
  })
})

