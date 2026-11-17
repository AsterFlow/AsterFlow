import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Adapter, Runtime } from '../packages/adapter/src/index'
import { AsterFlow } from '../core/src/index'
import { Request } from '../packages/request/src/index'
import { AsterResponse } from '../packages/response/src/index'
import { staticPlugin, StaticServer } from '../plugins/static/src/index'

let base = ''
let one = ''
let two = ''

beforeAll(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'aster-static2-'))
  one = path.join(base, 'one')
  two = path.join(base, 'two')
  await mkdir(path.join(one, 'dir'), { recursive: true })
  await mkdir(two)
  await writeFile(path.join(one, 'a.txt'), '0123456789')
  await writeFile(path.join(one, 'dir', 'index.html'), '<h1>dir</h1>')
  await writeFile(path.join(one, 'a?b.txt'), 'question')
  await writeFile(path.join(two, 'b.txt'), 'bee')
})

afterAll(async () => { await rm(base, { recursive: true, force: true }) })

async function twice() {
  const app = new AsterFlow({ driver: new Adapter({ runtime: Runtime.Node, listen: () => {} }) })
    .use(staticPlugin, { root: one, prefix: '/static', maxAge: 10 })
    .use(staticPlugin, { root: two, prefix: '/pre', maxAge: 99 })
  await Reflect.apply(app.listen, app, [{}])
  return app
}
type App = Awaited<ReturnType<typeof twice>>

async function call(app: App, url: string, headers: Record<string, string> = {}) {
  const Ctor = app.classes.get(Request)
  const request = new Ctor({} as never, { getBody: () => undefined, getHeaders: () => headers, getMethod: () => 'GET', getPathname: () => url })
  const response = await app.driver.dispatch(request, (r: AsterResponse) => r)
  if (!(response instanceof AsterResponse)) throw new Error(`no response for ${url}`)
  const web = response.toResponse({ method: 'GET' })
  return { status: web.status, text: await web.text(), header: (n: string) => web.headers.get(n) }
}

describe('static: two registrations', () => {
  test('each prefix serves its own root with its own config', async () => {
    const app = await twice()
    const a = await call(app, '/static/a.txt')
    expect(a.status).toBe(200)
    expect(a.text).toBe('0123456789')
    expect(a.header('cache-control')).toBe('public, max-age=10')
    const b = await call(app, '/pre/b.txt')
    expect(b.status).toBe(200)
    expect(b.text).toBe('bee')
    expect(b.header('cache-control')).toBe('public, max-age=99')
    expect((await call(app, '/pre/a.txt')).status).toBe(404)
    expect((await call(app, '/static/b.txt')).status).toBe(404)
    expect((await call(app, '/nowhere/a.txt')).status).toBe(404)
  })

  test('StaticServer.for keeps one server per config', () => {
    const c1 = { root: one }
    const c2 = { root: two }
    expect(StaticServer.for(c1)).toBe(StaticServer.for(c1))
    expect(StaticServer.for(c1)).not.toBe(StaticServer.for(c2))
  })
})

describe('static: getPath/getSearch', () => {
  test('query and fragment are not part of the file name', async () => {
    const app = await twice()
    const r = await call(app, '/static/a.txt?x=1#f')
    expect(r.status).toBe(200)
    expect(r.text).toBe('0123456789')
    const dir = await call(app, '/static/dir?x=1')
    expect(dir.status).toBe(301)
    expect(dir.header('location')).toBe('/static/dir/?x=1')
  })

  test('encoded ? in a file name', async () => {
    const app = await twice()
    const r = await call(app, '/static/a%3Fb.txt?q=1')
    expect(r.status).toBe(200)
    expect(r.text).toBe('question')
  })
})

describe('static: fd-based ranges', () => {
  test('full, partial, last byte and 416', async () => {
    const app = await twice()
    expect((await call(app, '/static/a.txt')).text).toBe('0123456789')
    const part = await call(app, '/static/a.txt', { range: 'bytes=2-4' })
    expect(part.status).toBe(206)
    expect(part.text).toBe('234')
    const last = await call(app, '/static/a.txt', { range: 'bytes=-1' })
    expect(last.status).toBe(206)
    expect(last.text).toBe('9')
    const bad = await call(app, '/static/a.txt', { range: 'bytes=50-60' })
    expect(bad.status).toBe(416)
    expect(bad.header('content-range')).toBe('bytes */10')
  })
})
