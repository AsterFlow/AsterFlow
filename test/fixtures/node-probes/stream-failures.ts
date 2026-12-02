import express from 'express'
import fastify from 'fastify'
import { createReadStream } from 'node:fs'
import { connect } from 'node:net'
import { Readable } from 'node:stream'
import { AsterFlow, Logger, type LogDetails, type LogLevel } from '../../../core/src/index'
import { adapters } from '../../../packages/adapter/src/index'
import { Method, RouteInspector } from '../../../packages/router/src/index'

/** Text of every error thrown by the routes: it must not reach a client in production. */
export const SECRET = 'secret-db-password'

/** What a client sees for one request. */
export interface FailureRow {
  status: number
  body: string
  /** The connection ended before the body did. */
  cut: boolean
}

/** Result of one adapter. */
export interface FailureResult {
  rows: Record<string, FailureRow>
  /** `Error` field of what was logged as an error. */
  logged: string[]
  /** What an event stream that never sends an event gives a client: its status, or `waiting` without headers. */
  idleEvents: number | 'waiting'
  /** An event stream that fails before its first event: its status and whether it was cut. */
  failedEvents: FailureRow
  /** An idle source is released when the client leaves before its first chunk. */
  released: boolean
}

class Recorder extends Logger {
  readonly errors: string[] = []
  protected override createChild(): this { return this }
  protected override write(level: LogLevel, _message: string, details?: LogDetails): void {
    if (level === 'error') this.errors.push(String(details?.Error))
  }
}

const bytes = (text: string) => new TextEncoder().encode(text)
const invalid = (...values: unknown[]) => new ReadableStream<Uint8Array>({
  start(controller) {
    for (const value of values) controller.enqueue(value as Uint8Array)
    controller.close()
  }
})

// eslint-disable-next-line require-yield
async function* throwing(): AsyncGenerator<string> { throw new Error(SECRET) }
async function* throwingLater(): AsyncGenerator<string> {
  yield ''
  await new Promise((resolve) => { setTimeout(resolve, 20) })
  throw new Error(SECRET)
}
async function* objectLater(): AsyncGenerator<string> {
  yield 'partial'
  await new Promise((resolve) => { setTimeout(resolve, 20) })
  yield { a: 1 } as never
}

/** Bodies that fail, by path. */
const SOURCES = {
  'object-mode': () => Readable.from([{ a: 1 }]),
  'number-chunk': () => invalid(5),
  'null-chunk': () => invalid(null),
  'throws-at-once': throwing,
  'throws-later': throwingLater,
  'missing-file': () => createReadStream(`/nope/${SECRET}`),
  'web-error': () => new ReadableStream<Uint8Array>({ start: (controller) => controller.error(new Error(SECRET)) }),
  'object-after-text': objectLater,
  views: () => invalid(bytes('a').buffer, new DataView(bytes('b').buffer), bytes('c'))
}

/** Runs the same failing streams on one adapter. */
export class StreamFailures {
  static async run(name: 'bun' | 'node' | 'express' | 'fastify'): Promise<FailureResult> {
    const logger = new Recorder()
    let release: () => void = () => undefined
    const released = new Promise<boolean>((resolve) => { release = () => resolve(true) })
    const app = new AsterFlow({ driver: adapters[name] as typeof adapters.node, logger, maxBodyBytes: 64 * 1024 })
    for (const [path, source] of Object.entries(SOURCES)) app.controller(new Method({ path: `/${path}` as '/x' }).handler(({ response }) => response.stream(source())))
    let opened: () => void = () => undefined
    const open = new Promise<void>((resolve) => { opened = resolve })
    app.controller(new Method({ path: '/idle' }).handler(({ response }) => response.stream(new ReadableStream({
      pull: () => {
        opened()
        return new Promise<void>(() => undefined)
      },
      cancel: () => release()
    }))))
    app.controller(RouteInspector.extend(new Method({ path: '/upload' }).type('post'), { rawBody: true }).handler(async ({ request, response }) => {
      let size = 0
      const body = request.getBodyStream()
      if (body) for await (const chunk of body) size += chunk.byteLength
      return response.success({ size })
    }))
    app.controller(new Method({ path: '/events' }).handler(({ response }) => response.stream(new ReadableStream({ pull: () => new Promise<void>(() => undefined) }), { contentType: 'text/event-stream' })))
    app.controller(new Method({ path: '/failed-events' }).handler(({ response }) => response.stream(throwingLater(), { immediate: true })))
    const args = { bun: [{ port: 0 }], node: [{ port: 0 }], express: [express(), 0], fastify: [fastify(), { port: 0 }] }[name]
    await Reflect.apply(app.listen, app, args)
    const server = app.driver.server as unknown as { port?: number, address?: () => { port: number } }
    const port = server.port ?? server.address!().port
    const rows: Record<string, FailureRow> = {}
    const call = async (path: string, init?: RequestInit): Promise<void> => {
      const res = await fetch(`http://localhost:${port}/${path.split(' ')[0]}`, init)
      let body = ''
      let cut = false
      const decoder = new TextDecoder()
      try {
        for await (const chunk of res.body ?? []) body += decoder.decode(chunk as Uint8Array)
      } catch {
        cut = true
      }
      rows[path] = { status: res.status, body, cut }
    }
    try {
      for (const path of Object.keys(SOURCES)) await call(path)
      await call('upload', { method: 'POST', body: bytes('x'.repeat(1000)) })
      await call('upload declared-too-large', { method: 'POST', body: bytes('x'.repeat(64 * 1024 + 1)) })
      const chunked: RequestInit & { duplex: 'half' } = { method: 'POST', body: invalid(bytes('x'.repeat(64 * 1024)), bytes('x')), duplex: 'half' }
      await call('upload chunked-too-large', chunked)
      await call('failed-events')
      const { 'failed-events': failedEvents, ...others } = rows
      const abort = new AbortController()
      const waiting = new Promise<'waiting'>((resolve) => { setTimeout(() => resolve('waiting'), 300) })
      const events = fetch(`http://localhost:${port}/events`, { signal: abort.signal }).then((res) => res.status, () => 'waiting' as const)
      const idleEvents = await Promise.race([events, waiting])
      abort.abort()
      const client = connect(port, 'localhost', () => { client.write('GET /idle HTTP/1.1\r\nHost: localhost\r\n\r\n') })
      client.on('error', () => undefined)
      await open
      client.destroy()
      const gaveUp = new Promise<boolean>((resolve) => { setTimeout(() => resolve(false), 2000) })
      return { rows: others, idleEvents, failedEvents: failedEvents!, logged: logger.errors, released: await Promise.race([released, gaveUp]) }
    } finally {
      await app.close({ force: true })
    }
  }
}
