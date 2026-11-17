import { afterEach, describe, expect, test } from 'bun:test'
import express from 'express'
import fastify from 'fastify'
import type { Server as HttpServer } from 'http'
import type { AddressInfo } from 'net'
import { AsterFlow, Logger } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import type { Adapter } from '../packages/adapter/src/controllers/Adapter'
import type { AnyAdapter, Runtime } from '../packages/adapter/src/types/adapter'
import { Method } from '../packages/router/src/index'
import { corsPlugin } from '../plugins/cors/src/index'

// Servidores reais (porta 0) em cada runtime: confirma que o `onSend` final
// cobre o caminho de envio nativo de Node, Express, Fastify e Bun, não só um transporte simulado.

class QuietLogger extends Logger {
  protected override write(): void {}
}

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn()
})

/** App visto sem o runtime concreto (os testes percorrem os quatro adapters). */
interface LooseApp {
  listen(...args: unknown[]): Promise<void>
  close(options?: { force?: boolean }): Promise<void>
  driver: Adapter<Runtime.Node>
}

interface Target {
  name: string
  driver: AnyAdapter
  listen(app: LooseApp): Promise<string>
}

const httpUrl = (server: HttpServer) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`

const targets: Target[] = [
  {
    name: 'node',
    driver: adapters.node,
    async listen(app) {
      await app.listen({ port: 0, host: '127.0.0.1' })
      return httpUrl(app.driver.server as HttpServer)
    }
  },
  {
    name: 'express',
    driver: adapters.express,
    async listen(app) {
      await app.listen(express(), 0, '127.0.0.1')
      return httpUrl(app.driver.server as HttpServer)
    }
  },
  {
    name: 'fastify',
    driver: adapters.fastify,
    async listen(app) {
      await app.listen(fastify(), { port: 0, host: '127.0.0.1' }, () => {})
      return httpUrl(app.driver.server as HttpServer)
    }
  },
  {
    name: 'bun',
    driver: adapters.bun,
    async listen(app) {
      await app.listen({ port: 0, hostname: '127.0.0.1' })
      return (app.driver.server as unknown as Bun.Server<unknown>).url.origin
    }
  }
]

async function start(target: Target): Promise<string> {
  const app = new AsterFlow({ driver: target.driver as Adapter<Runtime.Node>, logger: new QuietLogger() })
    .use(corsPlugin, { origin: 'https://a.test', credentials: true, maxAge: 60 })
    .controller(new Method({ path: '/hello' }).handler(({ response }) => response.setHeader('Vary', 'Accept').success({ ok: true })))
  const loose = app as unknown as LooseApp
  const url = await target.listen(loose)
  cleanup.push(() => loose.close({ force: true }))
  return url
}

describe.each(targets)('cors over a real $name server', (target) => {
  test('preflight: 204, no body, no Content-Type, each CORS header once', async () => {
    const url = await start(target)
    const res = await fetch(`${url}/hello`, {
      method: 'OPTIONS',
      headers: { origin: 'https://a.test', 'access-control-request-method': 'GET', 'access-control-request-headers': 'X-A' }
    })
    expect(res.status).toBe(204)
    expect(await res.text()).toBe('')
    expect(res.headers.get('content-type')).toBeNull()
    // Um cabeçalho duplicado chegaria como "a, a" pelo `Headers` do fetch.
    expect(res.headers.get('access-control-allow-origin')).toBe('https://a.test')
    expect(res.headers.get('access-control-allow-credentials')).toBe('true')
    expect(res.headers.get('access-control-allow-headers')).toBe('x-a')
    expect(res.headers.get('access-control-max-age')).toBe('60')
    expect(res.headers.get('vary')).toBe('Origin, Access-Control-Request-Method, Access-Control-Request-Headers')
  })

  test('actual request and 404: headers once, Vary merged', async () => {
    const url = await start(target)
    const ok = await fetch(`${url}/hello`, { headers: { origin: 'https://a.test' } })
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ ok: true })
    expect(ok.headers.get('access-control-allow-origin')).toBe('https://a.test')
    expect(ok.headers.get('vary')).toBe('Accept, Origin')

    const missing = await fetch(`${url}/missing`, { headers: { origin: 'https://a.test' } })
    expect(missing.status).toBe(404)
    expect(missing.headers.get('access-control-allow-origin')).toBe('https://a.test')
    expect(missing.headers.get('vary')).toBe('Origin')

    const denied = await fetch(`${url}/hello`, { headers: { origin: 'https://evil.test' } })
    expect(denied.headers.get('access-control-allow-origin')).toBeNull()
    expect(denied.headers.get('vary')).toBe('Accept, Origin')
  })
})
