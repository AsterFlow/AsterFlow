import express from 'express'
import fastify from 'fastify'
import { connect } from 'node:net'
import { z } from 'zod'
import { AsterFlow, Logger } from '../../../core/src/index'
import { adapters, type AnyAdapter } from '../../../packages/adapter/src/index'
import { AsterResponse } from '../../../packages/response/src/index'
import { Method, Middleware } from '../../../packages/router/src/index'

/** What a client sees for one request. */
export interface MatrixRow {
  status: number
  type: string | null
  body: unknown
}

/** Adapters of the matrix. */
export type MatrixAdapter = 'bun' | 'node' | 'express' | 'fastify'

class QuietLogger extends Logger {
  protected override write(): void {}
}

/** Runs the same app and the same requests on one adapter, so the results can be compared. */
export class AdapterMatrix {
  static #app(driver: AnyAdapter) {
    const refuse = new Middleware({ name: 'refuse', onRun: () => new AsterResponse().unauthorized({ by: 'middleware' }) })
    return new AsterFlow({ driver, logger: new QuietLogger() })
      .controller(new Method({ path: '/echo', methods: ['post'] }).handler(({ schema, response }) => response.send({ type: typeof schema, value: schema })))
      .controller(new Method({ path: '/signup', methods: ['post'] }).schema(z.object({ password: z.string() })).handler(({ response }) => response.status(201)))
      .controller(new Method({ path: '/silent' }).handler(({ response }) => response))
      // @ts-expect-error - the types ask for a response; plain JavaScript can return nothing
      .controller(new Method({ path: '/nothing' }).handler(() => undefined))
      .controller(new Method({ path: '/guarded' }).use([refuse]).handler(({ response }) => response.send('reached')))
      .controller(new Method({ path: '/own' }).handler(() => new AsterResponse().status(202).json({ own: true })))
      .controller(new Method({ path: '/thrown' }).handler(() => { throw new AsterResponse().forbidden({ thrown: true }) }))
  }

  /**
   * Starts the app on an ephemeral port.
   *
   * @param name - Adapter.
   * @returns The port and the function that stops the app.
   */
  static async listen(name: MatrixAdapter): Promise<{ port: number, close: () => Promise<void> }> {
    const app = AdapterMatrix.#app(adapters[name])
    const args = name === 'express' ? [express(), 0] : name === 'fastify' ? [fastify(), { port: 0 }] : [{ port: 0 }]
    await Reflect.apply(app.listen, app, args)
    const server = app.driver.server as unknown as { port?: number, address?: () => { port: number } }
    return { port: server.port ?? server.address!().port, close: () => app.close({ force: true }) }
  }

  /**
   * Sends every request of the matrix.
   *
   * @param name - Adapter.
   * @returns One row per request.
   */
  static async run(name: MatrixAdapter): Promise<Record<string, MatrixRow>> {
    const { port, close } = await AdapterMatrix.listen(name)
    const call = async (path: string, init?: RequestInit): Promise<MatrixRow> => {
      const res = await fetch(`http://localhost:${port}${path}`, init)
      const text = await res.text()
      const type = res.headers.get('content-type')
      return { status: res.status, type, body: type?.includes('json') ? JSON.parse(text) as unknown : text }
    }
    const post = (path: string, type: string | undefined, body: string) =>
      call(path, { method: 'POST', body: type === undefined ? new TextEncoder().encode(body) : body, headers: type === undefined ? {} : { 'content-type': type } })
    try {
      return {
        json: await post('/echo', 'application/json', '{"a":1}'),
        jsonSuffix: await post('/echo', 'application/problem+json; charset=utf-8', '{"a":1}'),
        form: await post('/echo', 'application/x-www-form-urlencoded', 'a=1&b=2'),
        text: await post('/echo', 'text/plain', 'hello'),
        untyped: await post('/echo', undefined, 'raw'),
        malformed: await post('/echo', 'application/json', '{bad'),
        tooLarge: await post('/echo', 'text/plain', 'x'.repeat(1024 * 1024 + 1)),
        atLimit: { ...await post('/echo', 'text/plain', 'x'.repeat(1024 * 1024)), body: 'omitted' },
        signup: await post('/signup', 'application/json', '{"password":"hunter2"}'),
        invalid: await post('/signup', 'application/json', '{"password":1}'),
        silent: await call('/silent'),
        nothing: await call('/nothing'),
        guarded: await call('/guarded'),
        own: await call('/own'),
        thrown: await call('/thrown'),
        missing: await call('/nope')
      }
    } finally {
      await close()
    }
  }

  /**
   * Sends a request line as is (clients normalize or refuse such paths).
   *
   * @param port - Server port.
   * @param target - Raw request target.
   * @returns The raw response.
   */
  static raw(port: number, target: string): Promise<string> {
    return new Promise((resolve, reject) => {
      let data = ''
      const socket = connect(port, 'localhost', () => { socket.write(`GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`) })
      socket.on('data', (chunk) => { data += chunk.toString() })
      socket.on('close', () => resolve(data))
      socket.on('error', reject)
    })
  }
}
