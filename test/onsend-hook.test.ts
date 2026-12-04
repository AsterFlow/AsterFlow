import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import type { AddressInfo } from 'net'
import { z } from 'zod'
import { AsterFlow, Logger, type LogDetails, type LogLevel } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import { Adapter } from '../packages/adapter/src/controllers/Adapter'
import { Runtime } from '../packages/adapter/src/types/adapter'
import { Plugin } from '../packages/plugin/src/controllers/Plugin'
import { AsterRequest } from '../packages/request/src/controllers/Request'
import { AsterResponse } from '../packages/response/src/controllers/Response'
import { ResponseStreamError } from '../packages/response/src/controllers/ResponseStream'
import { Method, Middleware } from '../packages/router/src/index'

/** Logger that keeps the lines instead of printing them. */
class MemoryLogger extends Logger {
  readonly lines: Array<{ level: LogLevel, message: string, details?: LogDetails }>

  constructor(scope?: string, lines: MemoryLogger['lines'] = []) {
    super(scope)
    this.lines = lines
  }

  protected override createChild(scope: string): this {
    return new MemoryLogger(scope, this.lines) as this
  }

  protected override write(level: LogLevel, message: string, details?: LogDetails): void {
    this.lines.push({ level, message, details })
  }
}

const apps: Array<{ close(): Promise<void> }> = []
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close()
})

/** The part of a Node app that the tests use. */
interface NodeApp {
  listen(options: { port: number, host: string }): Promise<void>
  close(): Promise<void>
  driver: Adapter<Runtime.Node>
}

async function start(app: NodeApp): Promise<string> {
  apps.push(app)
  await app.listen({ port: 0, host: '127.0.0.1' })
  return `http://127.0.0.1:${(app.driver.server!.address() as AddressInfo).port}`
}

type Seen = { status: number, path: string, routed: boolean }

/** Plugin that records every response seen by `onSend`. */
function recorder(seen: Seen[]) {
  return Plugin.create({ name: 'recorder' }).on('onSend', ({ response, request, router }) => {
    seen.push({ status: Number(response.getStatus()), path: request.getTarget(), routed: router !== undefined })
  })
}

const routes = () => [
  new Method({ path: '/ok' }).handler(({ response }) => response.success({ ok: true })),
  new Method({ path: '/boom' }).handler(() => { throw new Error('handler failed') }),
  new Method({ path: '/validate', methods: ['post'] }).schema(z.object({ name: z.string() })).handler(({ response }) => response.success({ ok: true }))
]

describe('onSend hook', () => {
  test('runs exactly once for 200, 404, 422, short-circuits and thrown handler errors', async () => {
    const seen: Seen[] = []
    const app = new AsterFlow({ logger: new MemoryLogger() })
      .use(Plugin.create({ name: 'gate' }).on('onRequest', ({ request, response }) => {
        if (request.getTarget() === '/blocked') return response.forbidden({ blocked: true })
      }))
      .use(recorder(seen))
    for (const route of routes()) app.controller(route)
    const url = await start(app)

    expect((await fetch(`${url}/ok`)).status).toBe(200)
    expect((await fetch(`${url}/missing`)).status).toBe(404)
    expect((await fetch(`${url}/validate`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })).status).toBe(422)
    expect((await fetch(`${url}/blocked`)).status).toBe(403)
    expect((await fetch(`${url}/boom`)).status).toBe(500)

    expect(seen).toEqual([
      { status: 200, path: '/ok', routed: true },
      { status: 404, path: '/missing', routed: false },
      { status: 422, path: '/validate', routed: true },
      { status: 403, path: '/blocked', routed: false },
      { status: 500, path: '/boom', routed: true }
    ])
  })

  test('covers adapter-level errors (onRequest throwing) and serialization failures', async () => {
    const seen: Seen[] = []
    const app = new AsterFlow({ logger: new MemoryLogger() })
      .use(Plugin.create({ name: 'explode' }).on('onRequest', ({ request, response }) => {
        if (request.getTarget() === '/adapter') throw new Error('adapter level')
        if (request.getTarget() === '/bigint') return response.success({ big: 1n })
      }))
      .use(recorder(seen))
    const url = await start(app)

    expect((await fetch(`${url}/adapter`)).status).toBe(500)
    const bigint = await fetch(`${url}/bigint`)
    expect(bigint.status).toBe(500)
    expect(await bigint.json()).toEqual(expect.objectContaining({ code: 'INTERNAL_ERROR' }))

    // Serialization failed after onSend: the fallback 500 goes through it too.
    expect(seen.map(({ status }) => status)).toEqual([500, 200, 500])
  })

  test('a returned AsterResponse replaces the outgoing one for later hooks and the client', async () => {
    const order: string[] = []
    const app = new AsterFlow({ logger: new MemoryLogger() })
      .use(Plugin.create({ name: 'replace' }).on('onSend', ({ response }) => {
        order.push(`replace:${response.getStatus()}`)
        return new AsterResponse().status(418).json({ teapot: true })
      }))
      .use(Plugin.create({ name: 'helmet-like' }).on('onSend', ({ response }) => {
        order.push(`headers:${response.getStatus()}`)
        response.setHeader('X-Frame-Options', 'DENY')
      }))
      .controller(routes()[0]!)
    const url = await start(app)

    const sent = await fetch(`${url}/ok`)
    expect(sent.status).toBe(418)
    expect(sent.headers.get('x-frame-options')).toBe('DENY')
    expect(await sent.json()).toEqual({ teapot: true })
    expect(order).toEqual(['replace:200', 'headers:418'])
  })

  test('a throwing hook becomes a 500 that still goes through the remaining hooks', async () => {
    const logger = new MemoryLogger()
    const later: number[] = []
    const app = new AsterFlow({ logger })
      .use(Plugin.create({ name: 'broken' }).on('onSend', () => { throw new Error('hook failed') }))
      .use(Plugin.create({ name: 'helmet' }).on('onSend', ({ response }) => {
        later.push(Number(response.getStatus()))
        response.setHeader('X-Frame-Options', 'DENY')
      }))
      .use(Plugin.create({ name: 'broken-again' }).on('onSend', () => { throw new Error('second failure') }))
      .use(Plugin.create({ name: 'cors' }).on('onSend', ({ response }) => { response.setHeader('Access-Control-Allow-Origin', '*') }))
      .controller(routes()[0]!)
    const url = await start(app)

    const sent = await fetch(`${url}/ok`)
    expect(sent.status).toBe(500)
    expect(await sent.json()).toEqual(expect.objectContaining({ code: 'INTERNAL_ERROR' }))
    expect(later).toEqual([500])
    // The second 500 replaces the first: only the hooks after it show up.
    expect(sent.headers.get('access-control-allow-origin')).toBe('*')
    expect(sent.headers.get('x-frame-options')).toBeNull()
    expect(logger.lines.filter(({ message }) => message === 'onSend hook failed')).toHaveLength(2)
  })

  test('onResponse semantics are unchanged: only routed, handled requests', async () => {
    let onResponse = 0
    let onSend = 0
    const app = new AsterFlow({ logger: new MemoryLogger() })
      .use(Plugin.create({ name: 'count' }).on('onResponse', () => { onResponse++ }).on('onSend', () => { onSend++ }))
      .controller(routes()[0]!)
    const url = await start(app)

    await fetch(`${url}/ok`)
    await fetch(`${url}/missing`)
    expect({ onResponse, onSend }).toEqual({ onResponse: 1, onSend: 2 })
  })

  test('onResponse runs when a matched route answers without its handler, not when it throws', async () => {
    const seen: string[] = []
    const app = new AsterFlow({ logger: new MemoryLogger() })
      .use(Plugin.create({ name: 'seen' })
        .on('onRequest', ({ request, response }) => request.getPath() === '/early' ? response.forbidden('no') : undefined)
        .on('onResponse', ({ request, response }) => { seen.push(`${request.getPath()} ${response.getStatus()}`) }))
      .controller(new Method({ path: '/body', methods: ['post'] }).schema(z.object({ a: z.string() })).handler(({ response }) => response.success({})))
      .controller(new Method({ path: '/guarded' })
        .use(new Middleware({ name: 'guard', onRun: ({ response }) => response.unauthorized('no') }))
        .handler(({ response }) => response.success({})))
      .controller(new Method({ path: '/throws' }).handler(() => { throw new Error('boom') }))
      .controller(new Method({ path: '/early' }).handler(({ response }) => response.success({})))
      .controller(new Method({ path: '/id/:id.number' }).handler(({ response }) => response.success({})))
    const url = await start(app)
    const post = (body: string) => fetch(`${url}/body`, { method: 'POST', headers: { 'content-type': 'application/json' }, body })
    const answers = [await post('{'), await post('{}')]
    for (const path of ['/guarded', '/throws', '/early', '/id/x', '/missing']) answers.push(await fetch(url + path))

    expect(answers.map(({ status }) => status)).toEqual([400, 422, 401, 500, 403, 400, 404])
    expect(seen).toEqual(['/body 400', '/body 422', '/guarded 401'])
  })

  test('a stream body flows through onSend and can be read back with serialize()', async () => {
    let streamed: unknown
    const app = new AsterFlow({ logger: new MemoryLogger() })
      .use(Plugin.create({ name: 'inspect' }).on('onSend', ({ response }) => { streamed = response.serialize().body }))
      .controller(new Method({ path: '/stream' }).handler(({ response }) => response.stream(new Blob(['chunked'], { type: 'text/plain' }))))
    const url = await start(app)

    expect(await (await fetch(`${url}/stream`)).text()).toBe('chunked')
    expect(streamed).toBeInstanceOf(Blob)
  })
})

describe('Adapter.dispatch with onSend', () => {
  const base = { getBody: () => ({}), getHeaders: () => ({}), getMethod: () => 'GET', getTarget: () => '/' }
  const request = new AsterRequest<Runtime.Node>(Object.create(null), base)
  const identity = (response: AsterResponse) => response

  test('the error path still sends the raw 500 when onSend throws', async () => {
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const adapter = new Adapter({ runtime: Runtime.Node, listen: () => {} })
      adapter.onRequest = () => { throw new Error('handler') }
      adapter.onSend = () => { throw new Error('onSend') }

      const response = await adapter.dispatch(request, identity)
      expect(response?.getStatus()).toBe(500)
      expect(errorSpy.mock.calls.map(([message]) => message)).toContain('onSend failed while sending an error response:')
    } finally {
      errorSpy.mockRestore()
    }
  })

  test('the error path logs through the adapter logger when present', async () => {
    const logger = new MemoryLogger()
    const adapter = new Adapter({ runtime: Runtime.Node, listen: () => {} })
    adapter.logger = logger
    adapter.onRequest = () => { throw new Error('handler') }
    adapter.onSend = (_request, response) => {
      if (response.getStatus() === 500) throw new Error('onSend')
      return response
    }
    expect((await adapter.dispatch(request, identity))?.getStatus()).toBe(500)
    expect(logger.lines.map(({ message }) => message)).toContain('onSend failed while sending an error response')
  })

  test('a ResponseStreamError is logged once and never answered with a 500', async () => {
    const logger = new MemoryLogger()
    const adapter = new Adapter({ runtime: Runtime.Node, listen: () => {} })
    adapter.onRequest = (_request, response) => response
    let sends = 0
    const failing = (aborted: boolean) => async () => {
      sends++
      throw new ResponseStreamError('stream', { cause: new Error('cause'), aborted })
    }

    const errorSpy = spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(await adapter.dispatch(request, failing(false))).toBeUndefined()
      expect(errorSpy).toHaveBeenCalledTimes(1)
      expect(await adapter.dispatch(request, failing(true))).toBeUndefined()
      expect(errorSpy).toHaveBeenCalledTimes(1)
    } finally {
      errorSpy.mockRestore()
    }

    adapter.logger = logger
    await adapter.dispatch(request, failing(false))
    await adapter.dispatch(request, failing(true))
    expect(logger.lines.map(({ level, message }) => `${level}:${message}`)).toEqual([
      'error:Failed to stream the response body',
      'debug:Client closed the connection while streaming the response'
    ])
    expect(sends).toBe(4)
  })

  test('two apps on the same singleton keep independent onSend, upgrades and handle', async () => {
    const one = new AsterFlow({ driver: adapters.node, logger: new MemoryLogger() })
    const two = new AsterFlow({ driver: adapters.node, logger: new MemoryLogger() })
    expect(one.driver.onSend).not.toBe(two.driver.onSend)
    expect(one.driver.upgrades).not.toBe(two.driver.upgrades)
    expect(one.driver.upgrades).not.toBe(adapters.node.upgrades)
    expect(Object.hasOwn(one.driver, 'handle')).toBe(true)

    await start(one)
    expect(one.driver.server).toBeDefined()
    expect(two.driver.server).toBeUndefined()
    expect(adapters.node.server).toBeUndefined()
  })
})
