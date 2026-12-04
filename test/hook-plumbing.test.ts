import { describe, expect, spyOn, test } from 'bun:test'
import { AsterFlow } from '../core/src/index'
import { Match } from '../packages/router/src/controllers/Match'
import { stripQuery } from '../packages/router/src/utils/path'
import { adapters } from '../packages/adapter/src/index'
import { Adapter } from '../packages/adapter/src/controllers/Adapter'
import { Runtime } from '../packages/adapter/src/types/adapter'
import { HookRunner, Plugin } from '../packages/plugin/src/index'
import { createBunRequest } from '../packages/request/src/index'
import { AsterRequest } from '../packages/request/src/controllers/Request'
import { AsterResponse, HttpErrorBody, isAsterResponse } from '../packages/response/src/index'
import { Method } from '../packages/router/src/index'

const app = new AsterFlow()

/**
 * @param instance - App passed to the hooks (the shared one by default).
 * @returns A runner bound to `instance`.
 */
function runner(instance = app): HookRunner {
  return new HookRunner({
    instance,
    isResponse: isAsterResponse,
    createErrorResponse: (error) => new AsterResponse().internalServerError(HttpErrorBody.internal(error))
  })
}

/**
 * @returns A fresh request input.
 */
function input() {
  return { request: createBunRequest(new Request('http://t/x')), response: new AsterResponse() }
}

describe('HookRunner fast paths and thenables', () => {
  test('empty events resolve without hooks', async () => {
    const empty = runner()
    const base = input()
    expect(await empty.run('onRequest', base)).toBeUndefined()
    expect(await empty.run('onSend', base)).toBe(base.response)
    expect(await empty.run('onFinal', base)).toBeUndefined()
    expect(await empty.run('onResponse', base)).toBeUndefined()
    expect(await empty.run('beforeInitialize', {})).toBeUndefined()
  })

  test('a sync throw becomes a rejection, never a sync throw', async () => {
    const hooks = runner()
    hooks.add(Plugin.create({ name: 'boom' })
      .on('onRequest', () => { throw new Error('req') })
      .on('onResponse', () => { throw new Error('res') })
      .build({ logger: app.logger }))
    const base = input()
    const pending = hooks.run('onRequest', base)
    expect(pending).toBeInstanceOf(Promise)
    await expect(pending).rejects.toThrow('req')
    await expect(hooks.run('onResponse', base)).rejects.toThrow('res')
  })

  test('sync and thenable results are honored in order', async () => {
    const order: string[] = []
    const replaced = new AsterResponse().success('replaced')
    const hooks = runner()
    const mix = Plugin.create({ name: 'mix' })
      .on('onSend', () => { order.push('sync') })
      .on('onSend', () => ({ then: (resolve: (value: AsterResponse) => void) => { order.push('thenable'); resolve(replaced) } }) as unknown as Promise<AsterResponse>)
      .on('onFinal', () => { throw new Error('final sync') })
      .on('onFinal', async () => { order.push('final async') })
      .on('onResponse', async () => { order.push('async') })
      .on('onResponse', () => { order.push('after') })
      .build({ logger: app.logger })
    hooks.add(mix)
    const base = input()
    const error = spyOn(mix.logger, 'error').mockImplementation(() => {})
    expect(await hooks.run('onSend', base)).toBe(replaced)
    await hooks.run('onFinal', base)
    await hooks.run('onResponse', base)
    expect(order).toEqual(['sync', 'thenable', 'final async', 'async', 'after'])
    expect(error).toHaveBeenCalledTimes(1)
    error.mockRestore()
  })

  test('onSend: a sync throw becomes the standard 500', async () => {
    const hooks = runner()
    const send = Plugin.create({ name: 'send' }).on('onSend', () => { throw new Error('send') }).build({ logger: app.logger })
    hooks.add(send)
    const error = spyOn(send.logger, 'error').mockImplementation(() => {})
    expect((await hooks.run('onSend', input())).getStatus()).toBe(500)
    error.mockRestore()
  })

  test('each runner passes its own instance, in a fresh args object with the plugin args', async () => {
    const seen: object[] = []
    const values: unknown[][] = []
    const plugin = Plugin.create({ name: 'args' })
      .on('onFinal', (args) => {
        seen.push(args)
        values.push([args.instance, args.plugin, args.context, args.logger, args.state])
      })
      .build({ logger: app.logger })
    const other = new AsterFlow()
    const base = input()
    const instances = [app, app, other]
    for (const instance of instances) {
      const hooks = runner(instance)
      hooks.add(plugin)
      await hooks.run('onFinal', base)
    }
    expect(Object.keys(seen[0]!)).toEqual(['request', 'response', 'instance', 'plugin', 'context', 'logger', 'state'])
    expect(seen[1]).not.toBe(seen[0])
    for (const [index, instance] of instances.entries()) {
      const expected = [instance, plugin, plugin.context, plugin.logger, plugin.state]
      expect(values[index]!.map((value, position) => value === expected[position])).toEqual([true, true, true, true, true])
    }
  })
})

describe('Adapter.dispatch plumbing', () => {
  /**
   * @returns A standalone Bun adapter clone.
   */
  function driver(): Adapter<Runtime.Bun> {
    const adapter: Adapter<Runtime.Bun> = Object.create(adapters.bun)
    adapter.logger = undefined
    return adapter
  }

  test('sync onRequest/onSend/send values are used without awaiting', async () => {
    const adapter = driver()
    const sent = new AsterResponse().success('ok')
    adapter.onRequest = () => sent
    adapter.onSend = (_request, response) => response
    const out = await adapter.dispatch(createBunRequest(new Request('http://t/'), AsterRequest), (response) => response)
    expect(out).toBe(sent)
  })

  test('finalHook logs a sync throw and a rejection, and skips when nothing is pending', async () => {
    const adapter = driver()
    const error = spyOn(console, 'error').mockImplementation(() => {})
    adapter.onRequest = () => new AsterResponse().success('ok')
    adapter.onFinal = () => { throw new Error('sync final') }
    await adapter.dispatch(createBunRequest(new Request('http://t/'), AsterRequest), (response) => response)
    adapter.onFinal = () => Promise.reject(new Error('async final'))
    await adapter.dispatch(createBunRequest(new Request('http://t/'), AsterRequest), (response) => response)
    let called = 0
    adapter.onFinal = () => { called++ }
    await adapter.dispatch(createBunRequest(new Request('http://t/'), AsterRequest), (response) => response)
    expect(called).toBe(1)
    expect(error.mock.calls.map((call) => call[0]).filter((message) => message === 'onFinal failed:')).toEqual(['onFinal failed:', 'onFinal failed:'])
    error.mockRestore()
  })
})

describe('core plumbing', () => {
  test('onFinal is skipped without hooks but runs a replaced final', async () => {
    let custom = 0
    const build = () => new AsterFlow({ driver: adapters.bun }).controller(new Method({ path: '/a' }).type(Method.GET).handler(({ response }) => response.success(1)))
    const plain = build()
    const observed = build()
    // Stands for a mixin/subclass that replaced the protected `final`.
    Reflect.set(observed, 'final', async () => { custom++ })
    const first = await plain.driver.dispatch(createBunRequest(new Request('http://t/a'), AsterRequest), (response) => response.toResponse())
    const second = await observed.driver.dispatch(createBunRequest(new Request('http://t/a'), AsterRequest), (response) => response.toResponse())
    expect([first?.status, second?.status]).toEqual([200, 200])
    expect(custom).toBe(1)
    expect(plain.driver.onFinal!(createBunRequest(new Request('http://t/a'), AsterRequest), new AsterResponse())).toBeUndefined()
  })

  test('routes.match accepts any method casing and strips query and fragment', () => {
    const routed = new AsterFlow().controller(new Method({ path: '/u/:id.number' }).type(Method.GET).handler(({ response }) => response.success(1)))
    for (const method of ['GET', 'get', 'Get']) {
      const match = routed.routes.match(method, '/u/7?x=1')
      expect(match?.pathname).toBe('/u/7')
      expect(match?.target).toBe('/u/7?x=1')
    }
    expect(routed.routes.match('GET', '/u/7#frag')?.pathname).toBe('/u/7')
    expect(stripQuery('/plain')).toBe('/plain')
    expect(stripQuery('/a#b?c')).toBe('/a')
    expect(new Match(routed.routes.list()[0]!, '/u/9?q').pathname).toBe('/u/9')
  })

  test('handler args with and without middleware context', async () => {
    const seen: Array<Record<string, unknown>> = []
    const routed = new AsterFlow({ driver: adapters.bun })
      .controller(new Method({ path: '/plain' }).type(Method.GET).handler((args) => { seen.push({ ...args }); return args.response.success(1) }))
    const res = await routed.driver.dispatch(createBunRequest(new Request('http://t/plain'), AsterRequest), (response) => response.toResponse())
    expect(res?.status).toBe(200)
    expect(Object.keys(seen[0]!).sort()).toEqual(['instance', 'plugins', 'request', 'response', 'schema', 'url'])
  })
})

describe('bun adapter send cache', () => {
  test('serves many distinct methods (cache stays bounded)', async () => {
    const server = new AsterFlow({ driver: adapters.bun }).controller(new Method({ path: '/m' }).type(Method.GET).handler(({ response }) => response.success(1)))
    await server.listen({ port: 0 })
    try {
      const port = server.driver.server!.port
      const statuses: number[] = []
      for (let index = 0; index < 40; index++) statuses.push((await fetch(`http://127.0.0.1:${port}/m`, { method: `X${index}` })).status)
      statuses.push((await fetch(`http://127.0.0.1:${port}/m`)).status)
      statuses.push((await fetch(`http://127.0.0.1:${port}/m`)).status)
      expect(statuses.every((status) => status < 500)).toBe(true)
      expect(statuses.slice(40)).toEqual([200, 200])
    } finally {
      await server.close({ force: true })
    }
  })
})
