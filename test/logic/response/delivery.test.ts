import { describe, expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { get } from 'node:http'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { createGzip, gunzipSync } from 'node:zlib'
import { Plugin } from '../../../packages/plugin/src/index'
import { AsterResponse, FileBody, ResponseStream } from '../../../packages/response/src/index'
import { Method } from '../../../packages/router/src/index'
import { compressionPlugin } from '../../../plugins/compression/src/index'
import { ADAPTER_NAMES, serveApp } from '../../helpers/serve-app'
import { tempDir } from '../../helpers/temp-dir'

const path = join(tempDir('asterflow-delivery-'), 'report.txt')
const content = 'one line of the report\n'.repeat(16_000)
writeFileSync(path, content)

const settles = (promise: Promise<unknown>) => Promise.race([promise.then(() => true), Bun.sleep(2000).then(() => false)])

describe('a FileBody rewritten by a plugin', () => {
  for (const name of ADAPTER_NAMES) {
    test(`${name}: compression sends the whole file and releases the descriptor`, async () => {
      const opened: FileBody[] = []
      const app = await serveApp(name, (app) => app.use(compressionPlugin).controller(new Method({ path: '/report', type: ['get'] }).handler(async ({ response }) => {
        const body = await FileBody.open(path)
        opened.push(body)
        return response.file(body, 'text/plain')
      })))
      try {
        const res = await fetch(`${app.url}/report`, { headers: { 'accept-encoding': 'gzip' }, decompress: false } as RequestInit)
        expect(res.headers.get('content-encoding')).toBe('gzip')
        expect(gunzipSync(await res.arrayBuffer()).toString()).toBe(content)
        expect(await settles(opened[0]!.whenClosed)).toBe(true)
      } finally {
        await app.close()
      }
    })
  }

  test('replaceBody() with a stream hands the file over; with text or bytes it closes it', async () => {
    const piped = await FileBody.open(path)
    const response = new AsterResponse().file(piped, 'text/plain')
    response.replaceBody(Readable.from(piped).pipe(createGzip())).setHeader('Content-Encoding', 'gzip')
    expect(gunzipSync(await response.toResponse().arrayBuffer()).toString()).toBe(content)
    expect(await settles(piped.whenClosed)).toBe(true)

    for (const plain of ['short', new Uint8Array([1])]) {
      const replaced = await FileBody.open(path)
      new AsterResponse().file(replaced).replaceBody(plain)
      expect(await settles(replaced.whenClosed)).toBe(true)
    }
  })
})

describe('a client that leaves while the source is idle', () => {
  for (const name of ADAPTER_NAMES) {
    test(`${name}: the source is destroyed`, async () => {
      const source = new Readable({ read() {} })
      source.push('first chunk')
      const closed = new Promise((resolve) => source.once('close', resolve))
      const app = await serveApp(name, (app) => app.controller(new Method({ path: '/tail', type: ['get'] }).handler(({ response }) => response.stream(source))))
      try {
        const req = get(`${app.url}/tail`, (res) => { res.once('data', () => req.destroy()) })
        req.on('error', () => undefined)
        expect(await settles(closed)).toBe(true)
        expect(source.destroyed).toBe(true)
      } finally {
        await app.close()
      }
    })
  }

  test('a generator without destroy() is asked to return', async () => {
    let returned = false
    async function* source() {
      try { for (;;) yield 'x' } finally { returned = true }
    }
    const reader = (ResponseStream.toWeb(source()) as ReadableStream<Uint8Array>).getReader()
    await reader.read()
    await reader.cancel()
    expect(returned).toBe(true)
  })
})

describe('what goes on the wire', () => {
  const run = async (name: typeof ADAPTER_NAMES[number], handler: (response: AsterResponse) => unknown, method = 'GET') => {
    const app = await serveApp(name, (app) => app.controller(new Method({ path: '/r', type: ['get', 'head'] }).handler(({ response }) => handler(response as never) as never)))
    try {
      const res = await fetch(`${app.url}/r`, { method })
      return { status: res.status, type: res.headers.get('content-type'), text: await res.text() }
    } finally {
      await app.close()
    }
  }

  for (const name of ADAPTER_NAMES) {
    test(`${name}: an object keeps the JSON media type the handler chose`, async () => {
      expect(await run(name, (response) => response.setHeader('Content-Type', 'application/problem+json').status(400).send({ title: 'bad' })))
        .toEqual({ status: 400, type: 'application/problem+json', text: '{"title":"bad"}' })
      expect((await run(name, (response) => response.send({ a: 1 }))).type).toBe('application/json')
    })

    test(`${name}: no body is empty, not the text undefined`, async () => {
      for (const handler of [(r: AsterResponse) => r.status(200), (r: AsterResponse) => r.success(undefined), (r: AsterResponse) => r.status(200).send(undefined)]) {
        const sent = await run(name, handler)
        expect([sent.status, sent.text]).toEqual([200, ''])
      }
      expect((await run(name, (response) => response.json(undefined), 'HEAD')).status).toBe(200)
    })
  }
})

describe('header names in any casing', () => {
  test('the last write wins, and getHeader() gives what is sent', () => {
    const response = new AsterResponse()
      .setHeader('Cache-Control', 'private')
      .setHeader('cache-control', 'no-store')
      .setHeader('Cache-Control', 'public')
    expect(response.getHeader('CACHE-CONTROL')).toBe('public')
    expect(response.serialize().headers.get('cache-control')).toBe('public')
    response.setHeaders({ 'CONTENT-type': 'text/x' }).json({ a: 1 })
    expect(response.getHeader('content-type')).toBe('application/json')
    expect(Object.keys(response.context.header)).toEqual(['Cache-Control', 'Content-Type'])
  })
})

describe('cookies', () => {
  const lines = (response: AsterResponse) => response.serialize().headers.getSetCookie()

  test.each(['x; Domain=evil.com', 'x\r\nSet-Cookie: y=1', 'a b', 'a,b', '"', 'é'])('the short form refuses the value %p', (value) => {
    expect(() => new AsterResponse().setCookie('lang', value)).toThrow('Invalid value for cookie "lang"')
  })

  test('a context built by hand is validated when the response is sent', () => {
    const response = new AsterResponse({ context: { header: {}, cookies: { lang: 'x; Domain=evil.com' } } })
    expect(() => response.serialize()).toThrow('Invalid value for cookie "lang"')
  })

  test('the last call wins per name, domain and path, with or without options', () => {
    expect(lines(new AsterResponse().setCookie('s', '1', { httpOnly: true }).setCookie('s', '2') as never)).toEqual(['s=2'])
    expect(lines(new AsterResponse().setCookie('s', '1').setCookie('s', '2', { httpOnly: true }) as never)).toEqual(['s=2; HttpOnly'])
    expect(lines(new AsterResponse().setCookie('s', '1', { path: '/' }).setCookie('s', '2', { path: '/', secure: true }))).toEqual(['s=2; Path=/; Secure'])
  })

  test('another path is another cookie', () => {
    expect(lines(new AsterResponse().setCookie('s', '1', { path: '/a' }).setCookie('s', '2', { path: '/b' }))).toEqual(['s=1; Path=/a', 's=2; Path=/b'])
  })
})

describe('a plugin that rewrites the body', () => {
  // Same code as the README of @asterflow/response.
  const gzip = Plugin.create({ name: 'gzip' }).on('onSend', ({ request, response }) => {
    const { headers, body } = response.serialize()
    if (body === null || headers.has('content-encoding') || !request.getHeader('accept-encoding')?.includes('gzip')) return
    const source = ResponseStream.isStream(body) ? ResponseStream.toWeb(body) : new Response(body).body!
    const readable = source instanceof Blob ? source.stream() : source
    response
      .replaceBody(readable.pipeThrough(new CompressionStream('gzip')))
      .setHeader('Content-Encoding', 'gzip')
      .appendHeader('Vary', 'Accept-Encoding')
  })

  for (const name of ADAPTER_NAMES) {
    test(`${name}: files, objects and cookies survive it`, async () => {
      const app = await serveApp(name, (app) => app.use(gzip)
        .controller(new Method({ path: '/file', type: ['get'] }).handler(async ({ response }) => response.file(await FileBody.open(path), 'text/plain')))
        .controller(new Method({ path: '/json', type: ['get'] }).handler(({ response }) => response.setCookie('a', '1').setCookie('b', '2', { path: '/' }).success({ ok: true }))))
      const get = (route: string) => fetch(`${app.url}${route}`, { headers: { 'accept-encoding': 'gzip' } })
      try {
        expect(await (await get('/file')).text()).toBe(content)
        const json = await get('/json')
        expect(json.headers.get('content-encoding')).toBe('gzip')
        expect(json.headers.getSetCookie()).toEqual(['a=1', 'b=2; Path=/'])
        expect(await json.json()).toEqual({ ok: true })
      } finally {
        await app.close()
      }
    })
  }
})

describe('HEAD', () => {
  for (const name of ADAPTER_NAMES) {
    test(`${name}: declares the length of the GET, and none when the GET has none`, async () => {
      let released = false
      async function* source() {
        try {
          yield 'part'
        } finally {
          released = true
        }
      }
      const app = await serveApp(name, (app) => app
        .controller(new Method({ path: '/stream', type: ['get', 'head'] }).handler(({ response }) => response.stream(Object.assign(source(), { destroy: () => { released = true } }), { contentType: 'text/plain' })))
        .controller(new Method({ path: '/encoded', type: ['get', 'head'] }).handler(({ response }) => response.setHeader('Content-Encoding', 'gzip').send('bytes')))
        .controller(new Method({ path: '/json', type: ['get', 'head'] }).handler(({ response }) => response.json({ ok: true }))))
      const head = (route: string) => fetch(`${app.url}${route}`, { method: 'HEAD', decompress: false } as RequestInit)
      try {
        for (const route of ['/stream', '/encoded']) {
          const res = await head(route)
          expect([res.status, res.headers.get('content-length'), await res.text()]).toEqual([200, null, ''])
        }
        expect(released).toBe(true)
        expect((await head('/json')).headers.get('content-length')).toBe('11')
      } finally {
        await app.close()
      }
    })
  }
})
