import { describe, expect, spyOn, test } from 'bun:test'
import { readFile, writeFile } from 'fs/promises'
import { join } from 'path'
import { AsterFlow } from '../core/src/index'
import { Adapter, Runtime } from '../packages/adapter/src/index'
import { Request } from '../packages/request/src/index'
import type { AsterResponse } from '../packages/response/src/index'
import { Method, RouteInspector, type AnyRouter } from '../packages/router/src/index'
import * as multipartModule from '../plugins/multipart/src/index'
import { MultipartParser, MultipartRequest, multipartPlugin } from '../plugins/multipart/src/index'
import { tempDir } from './helpers/temp-dir'

const driver = new Adapter({ runtime: Runtime.Node, listen: () => {} })
const BOUNDARY = '----plugin'

function makeApp(...routes: AnyRouter[]) {
  const app = new AsterFlow({ driver }).use(multipartPlugin)
  for (const route of routes) app.controller(route)
  return app
}

type App = ReturnType<typeof makeApp>

async function send(app: App, path: string, init: RequestInit) {
  const raw = new globalThis.Request(`http://local${path}`, { method: 'POST', ...init })
  const request = new (app.classes.get(Request))(raw as never, {
    getBody: () => undefined,
    getHeaders: () => Object.fromEntries(raw.headers) as Record<string, string>,
    getMethod: () => raw.method,
    getPathname: () => new URL(raw.url).pathname
  })
  const response = await app.driver.dispatch(request as never, (r) => r) as AsterResponse
  const web = response.toResponse()
  return { status: web.status, body: await web.json() as Record<string, unknown> }
}

function multipartInit(): RequestInit {
  const body = [
    `--${BOUNDARY}`,
    'Content-Disposition: form-data; name="avatar"; filename="a.png"',
    'Content-Type: image/png',
    '',
    'hello',
    `--${BOUNDARY}--`,
    ''
  ].join('\r\n')
  return { body, headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` } }
}

/** Route in the documented style: no path, verb via `.type()`; the path comes from the mount (as in @asterflow/fs). */
function uploadRoute(seen: unknown[]) {
  const route = new Method()
    .type(Method.POST)
    .multipart({ avatar: { required: true } })
    .handler(({ request, response }) => {
      const file = request.getFile('avatar')
      const helpers = request as unknown as MultipartRequest
      seen.push({ filename: file.filename, all: helpers.getFiles().length, has: helpers.hasFiles() })
      return response.success({ ok: true })
    })
  RouteInspector.mount(route, '/upload')
  return route
}

describe('multipartPlugin onRequest', () => {
  test('parses files for a path-less route mounted like @asterflow/fs', async () => {
    const seen: unknown[] = []
    const app = makeApp(uploadRoute(seen))
    const { status } = await send(app, '/upload', multipartInit())

    expect(status).toBe(200)
    expect(seen).toEqual([{ filename: 'a.png', all: 1, has: true }])
  })

  test('rejects a non-multipart body on a route declaring .multipart()', async () => {
    const seen: unknown[] = []
    const app = makeApp(uploadRoute(seen))
    const { status, body } = await send(app, '/upload', {
      body: JSON.stringify({ a: 1 }),
      headers: { 'content-type': 'application/json' }
    })

    expect(status).toBe(400)
    expect(body.code).toBe('PARSE_ERROR')
    expect(body.message).toBe('Expected a multipart/form-data request')
    expect(seen).toEqual([])
  })

  test('file helpers return empty results without multipart', async () => {
    const seen: unknown[] = []
    const route = new Method().type(Method.POST).handler(({ request, response }) => {
      seen.push({ all: request.getFiles?.(), has: request.hasFiles?.() })
      return response.success({ ok: true })
    })
    RouteInspector.mount(route, '/plain')
    const app = makeApp(route)
    const { status } = await send(app, '/plain', { body: '{}', headers: { 'content-type': 'application/json' } })

    expect(status).toBe(200)
    expect(seen).toEqual([{ all: [], has: false }])
  })

  test('file helpers cover lookup, filtering, saving and cleanup', async () => {
    const dir = tempDir('mp-helpers-')
    const temp = join(dir, 'tmp-file')
    await writeFile(temp, 'x')
    const seen: unknown[] = []
    const route = new Method().type(Method.POST).handler(async ({ request, response }) => {
      const helpers = request as unknown as MultipartRequest
      const saved = await helpers.saveAll(dir)
      const files = helpers.getFiles()
      files[0]!.tempPath = temp
      await helpers.cleanupMultipart()
      seen.push({
        byName: helpers.getFiles('avatar').length,
        other: helpers.getFiles('nope').length,
        missing: helpers.getFile('nope'),
        png: helpers.getFilesByType('image/png').length,
        jpeg: helpers.getFilesByType('image/jpeg').length,
        saved: await readFile(saved[0]!, 'utf8'),
        tempGone: await readFile(temp).then(() => false, () => true)
      })
      return response.success({ ok: true })
    })
    RouteInspector.mount(route, '/helpers')
    const { status } = await send(makeApp(route), '/helpers', multipartInit())

    expect(status).toBe(200)
    expect(seen).toEqual([{ byName: 1, other: 0, missing: undefined, png: 1, jpeg: 0, saved: 'hello', tempGone: true }])
  })

  test('empty-file helpers save and clean nothing', async () => {
    const seen: unknown[] = []
    const route = new Method().type(Method.POST).handler(async ({ request, response }) => {
      const helpers = request as unknown as MultipartRequest
      seen.push({ saved: await helpers.saveAll('/nonexistent'), byType: helpers.getFilesByType('image/png'), file: helpers.getFile('a') })
      await helpers.cleanupMultipart()
      return response.success({ ok: true })
    })
    RouteInspector.mount(route, '/empty')
    const { status } = await send(makeApp(route), '/empty', { body: '{}', headers: { 'content-type': 'application/json' } })

    expect(status).toBe(200)
    expect(seen).toEqual([{ saved: [], byType: [], file: undefined }])
  })

  test('a plain Error from the parser becomes a PARSE_ERROR response', async () => {
    const spy = spyOn(MultipartParser.prototype, 'parse').mockImplementation(async () => { throw new Error('boom') })
    try {
      const { status, body } = await send(makeApp(uploadRoute([])), '/upload', multipartInit())
      expect(status).toBe(400)
      expect(body.code).toBe('PARSE_ERROR')
      expect(body.message).toBe('boom')
    } finally {
      spy.mockRestore()
    }
  })

  test('a non-Error throw becomes an Unknown error response', async () => {
    const spy = spyOn(MultipartParser.prototype, 'parse').mockImplementation(async () => { throw 'nope' })
    try {
      const { status, body } = await send(makeApp(uploadRoute([])), '/upload', multipartInit())
      expect(status).toBe(400)
      expect(body.message).toBe('Unknown error')
    } finally {
      spy.mockRestore()
    }
  })
})

describe('multipart public exports', () => {
  test('keeps every runtime symbol exported before the types reorganisation', () => {
    const expected = ['DEFAULT_CONFIG', 'resolveConfig', 'ErrorCodes', 'MultipartError', 'MultipartParser', 'parseMultipart', 'MultipartRequest', 'multipartPlugin', 'default']
    for (const name of expected) expect(Object.keys(multipartModule)).toContain(name)
  })
})
