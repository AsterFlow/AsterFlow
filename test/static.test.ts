import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import express from 'express'
import fastify from 'fastify'
import { readdir } from 'node:fs/promises'
import { mkdir, mkdtemp, rename, rm, stat, symlink, unlink, utimes, writeFile } from 'node:fs/promises'
import type { Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { existsSync } from 'node:fs'
import { gunzipSync, gzipSync } from 'node:zlib'
import { AsterFlow, Logger } from '../core/src/index'
import { adapters } from '../packages/adapter/src/index'
import { Adapter, Runtime } from '../packages/adapter/src/index'
import { Request } from '../packages/request/src/index'
import { AsterResponse } from '../packages/response/src/index'
import { Method } from '../packages/router/src/index'
import defaultExport, {
  DEFAULT_CONFIG,
  MimeTypes,
  StaticConditional,
  StaticError,
  StaticFile,
  StaticRange,
  StaticServer,
  staticPlugin,
  type StaticConfig
} from '../plugins/static/src/index'

let base: string
let root: string
const MTIME = new Date('2024-01-02T03:04:05.000Z')
const SECRET = 'TOP-SECRET-OUTSIDE'
// Silencia os avisos do beforeInitialize; os testes dedicados verificam as chamadas.
let warn: ReturnType<typeof spyOn<Logger, 'warn'>>

beforeAll(async () => {
  warn = spyOn(Logger.prototype, 'warn').mockImplementation(() => {})
  base = await mkdtemp(path.join(os.tmpdir(), 'aster-static-'))
  root = path.join(base, 'public')
  await mkdir(path.join(root, 'dir'), { recursive: true })
  await mkdir(path.join(root, 'empty-dir'))
  await mkdir(path.join(root, 'evil.com'))
  const files: Record<string, string | Uint8Array> = {
    'index.html': '<h1>home</h1>',
    'a.txt': '0123456789',
    'style.css': 'body{}',
    'app.js': 'console.log(1)',
    'data.unknownext': 'x',
    'dir/index.html': '<h1>dir</h1>',
    'empty.txt': '',
    '.env': 'SECRET=1',
    'about.html': '<h1>about</h1>',
    'a.txt.br': 'BROTLI',
    'a.txt.gz': gzipSync('0123456789'),
    'é.txt': 'acento',
    'only.css': 'x'
  }
  for (const [name, content] of Object.entries(files)) await writeFile(path.join(root, name), content)
  // `only.css.br` é um diretório: nunca é escolhido como variante.
  await mkdir(path.join(root, 'only.css.br'))
  await writeFile(path.join(base, 'outside-secret.txt'), SECRET)
  await symlink(path.join(base, 'outside-secret.txt'), path.join(root, 'out'))
  await symlink(path.join(root, 'a.txt'), path.join(root, 'in'))
  for (const name of Object.keys(files)) await utimes(path.join(root, name), MTIME, MTIME)
})

afterAll(async () => {
  warn.mockRestore()
  await rm(base, { recursive: true, force: true })
})


function makeApp(config: Partial<StaticConfig>, ...routes: Method<any>[]) {
  const app = new AsterFlow({ driver: new Adapter({ runtime: Runtime.Node, listen: () => {} }) }).use(staticPlugin, { root, ...config })
  for (const route of routes) app.controller(route)
  return app
}
type App = ReturnType<typeof makeApp>

async function ready(config: Partial<StaticConfig> = {}, ...routes: Method<any>[]) {
  const app = makeApp(config, ...routes)
  await Reflect.apply(app.listen, app, [{}])
  return app
}

/** Request da classe efetiva do app (com mixins). O `raw` é irrelevante: os getters são injetados. */
function makeRequest(app: App, url: string, headers: Record<string, string> = {}, method = 'GET') {
  const Ctor = app.classes.get(Request)
  // Único cast: o `raw` do runtime não é usado, os getters abaixo substituem a leitura dele.
  return new Ctor({} as never, { getBody: () => undefined, getHeaders: () => headers, getMethod: () => method, getPathname: () => url })
}

async function call(app: App, url: string, headers: Record<string, string> = {}, method = 'GET') {
  const request = makeRequest(app, url, headers, method)
  const response = await app.driver.dispatch(request, (r: AsterResponse) => r)
  // dispatch devolve `T | undefined`: estreita sem cast (uma regressão no tipo falha aqui).
  if (!(response instanceof AsterResponse)) throw new Error(`dispatch returned no response for ${url}`)
  const web = response.toResponse({ method })
  const bytes = new Uint8Array(await web.arrayBuffer())
  return { response, web, status: web.status, bytes, text: new TextDecoder().decode(bytes), header: (name: string) => web.headers.get(name) }
}

describe('basic serving', () => {
  let app: App
  beforeAll(async () => { app = await ready({ mimeTypes: { unknownext: 'application/x-custom' } }) })

  test('GET serves body, type and length', async () => {
    const res = await call(app, '/a.txt')
    expect(res.status).toBe(200)
    expect(res.text).toBe('0123456789')
    expect(res.header('content-type')).toBe('text/plain; charset=utf-8')
    expect(res.header('content-length')).toBe('10')
    expect(res.header('accept-ranges')).toBe('bytes')
    expect(res.header('cache-control')).toBe('public, max-age=0')
    expect(res.header('last-modified')).toBe(MTIME.toUTCString())
    expect(res.header('etag')).toMatch(/^W\/"a-[0-9a-f]+"$/)
    expect(res.header('vary')).toBeNull()
  })

  test('content types', async () => {
    expect((await call(app, '/style.css')).header('content-type')).toBe('text/css; charset=utf-8')
    expect((await call(app, '/app.js')).header('content-type')).toBe('text/javascript; charset=utf-8')
    expect((await call(app, '/about.html')).header('content-type')).toBe('text/html; charset=utf-8')
    expect((await call(app, '/data.unknownext')).header('content-type')).toBe('application/x-custom')
    expect((await call(app, '/%C3%A9.txt')).text).toBe('acento')
  })

  test('empty file', async () => {
    const res = await call(app, '/empty.txt')
    expect(res.status).toBe(200)
    expect(res.text).toBe('')
    expect(res.header('content-length')).toBe('0')
  })

  test('HEAD has headers and no body', async () => {
    const res = await call(app, '/a.txt', { range: 'bytes=0-1' }, 'HEAD')
    // HEAD segue o mesmo caminho do GET (RFC 9110 §9.3.2): Range dá 206, sem corpo.
    expect(res.status).toBe(206)
    expect(res.text).toBe('')
    expect(res.header('content-range')).toBe('bytes 0-1/10')
    expect(res.header('content-length')).toBe('2')
    const full = await call(app, '/a.txt', {}, 'HEAD')
    const get = await call(app, '/a.txt')
    expect(full.text).toBe('')
    for (const name of ['content-type', 'content-length', 'etag', 'last-modified', 'accept-ranges', 'cache-control', 'content-encoding']) {
      expect(full.header(name)).toBe(get.header(name))
    }
    expect(full.header('content-length')).toBe('10')
    const cached = await call(app, '/a.txt', { 'if-none-match': res.header('etag')! }, 'HEAD')
    expect(cached.status).toBe(304)
    expect(cached.text).toBe('')
    const bad = await call(app, '/a.txt', { range: 'bytes=20-' }, 'HEAD')
    expect(bad.status).toBe(416)
    expect(bad.header('content-range')).toBe('bytes */10')
  })

  test('index files, directory redirect and misses', async () => {
    expect((await call(app, '/')).text).toBe('<h1>home</h1>')
    expect((await call(app, '/dir/')).text).toBe('<h1>dir</h1>')
    const redirect = await call(app, '/dir?q=1')
    expect(redirect.status).toBe(301)
    expect(redirect.header('location')).toBe('/dir/?q=1')
    expect((await call(app, '/empty-dir/')).status).toBe(404)
    // Diretório sem índice: nada de 301 para uma URL que daria 404.
    expect((await call(app, '/empty-dir')).status).toBe(404)
    // `//evil.com` nunca vira um Location protocol-relative.
    const open = await call(app, '//evil.com')
    expect(open.status).toBe(404)
    expect((await call(app, '/a.txt/')).status).toBe(404)
    expect((await call(app, '/about')).status).toBe(404)
    const missing = await call(app, '/nope.txt')
    expect(missing.status).toBe(404)
    expect(JSON.parse(missing.text).code).toBe('ROUTE_NOT_FOUND')
  })

  test('non GET/HEAD falls through', async () => {
    const post = await call(app, '/a.txt', {}, 'POST')
    expect(post.status).toBe(404)
    expect(JSON.parse(post.text).code).toBe('ROUTE_NOT_FOUND')
  })
})

describe('prefix and options', () => {
  test('prefix boundary and user routes', async () => {
    const app = await ready({ prefix: 'assets/' }, new Method({ path: '/hello' }).handler(({ response }) => response.success({ ok: true })))
    expect((await call(app, '/assets/a.txt')).text).toBe('0123456789')
    expect((await call(app, '/assetsx/a.txt')).status).toBe(404)
    expect((await call(app, '/assets')).header('location')).toBe('/assets/')
    expect((await call(app, '/assets/dir')).header('location')).toBe('/assets/dir/')
    expect((await call(app, '/hello')).text).toBe('{"ok":true}')
    expect(StaticServer.normalizePrefix()).toBe('')
    expect(StaticServer.normalizePrefix('/x')).toBe('/x')
  })

  test('index:false and extensions', async () => {
    const app = await ready({ index: false, extensions: ['html'] })
    expect((await call(app, '/dir/')).status).toBe(404)
    expect((await call(app, '/about')).text).toBe('<h1>about</h1>')
    expect((await call(app, '/missing')).status).toBe(404)
  })

  test('cache control variants and setHeaders', async () => {
    const seen: string[] = []
    const app = await ready({ maxAge: 3600, immutable: true, setHeaders: (response, file, stat) => { seen.push(`${path.basename(file)}:${stat.size}`); response.setHeader('X-Static', '1') } })
    const res = await call(app, '/a.txt')
    expect(res.header('cache-control')).toBe('public, max-age=3600, immutable')
    expect(res.header('x-static')).toBe('1')
    expect(seen).toEqual(['a.txt:10'])
    // setHeaders também chega ao 304 (RFC 9110 §15.4.5).
    const notModified = await call(app, '/a.txt', { 'if-none-match': res.header('etag')! })
    expect(notModified.status).toBe(304)
    expect(notModified.header('x-static')).toBe('1')
    expect((await call(await ready({ immutable: true }), '/a.txt')).header('cache-control')).toBe('public, max-age=0')
    const off = await call(await ready({ cacheControl: false, etag: false, lastModified: false, acceptRanges: false }), '/a.txt', { range: 'bytes=0-1' })
    expect(off.status).toBe(200)
    expect(off.header('cache-control')).toBeNull()
    expect(off.header('etag')).toBeNull()
    expect(off.header('last-modified')).toBeNull()
    expect(off.header('accept-ranges')).toBeNull()
  })

  test('directory redirect is built from normalized segments', async () => {
    await writeFile(path.join(root, 'evil.com', 'index.html'), 'x')
    try {
      const app = await ready()
      const res = await call(app, '//evil.com?x=1')
      expect(res.status).toBe(301)
      expect(res.header('location')).toBe('/evil.com/?x=1')
    } finally {
      await unlink(path.join(root, 'evil.com', 'index.html'))
    }
  })

  test('maxAge must be finite and >= 0', async () => {
    for (const maxAge of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
      expect(() => new StaticServer({ root, maxAge })).toThrow(expect.objectContaining({ code: 'INVALID_MAX_AGE' }))
    }
  })

  test('fallthrough:false answers 404, 405, 400', async () => {
    warn.mockClear()
    const app = await ready({ fallthrough: false }, new Method({ path: '/api', methods: ['post'] }).handler(({ response }) => response.success({ api: true })))
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('fallthrough'), expect.anything())
    // Uma rota casada sempre vence o 404/405 do plugin.
    expect((await call(app, '/api', {}, 'POST')).text).toBe('{"api":true}')
    const missing = await call(app, '/nope.txt')
    expect(missing.status).toBe(404)
    expect(JSON.parse(missing.text).code).toBe('FILE_NOT_FOUND')
    const post = await call(app, '/a.txt', {}, 'POST')
    expect(post.status).toBe(405)
    expect(post.header('allow')).toBe('GET, HEAD')
    const bad = await call(app, '/%E0%A4%A')
    expect(bad.status).toBe(400)
    expect(JSON.parse(bad.text).code).toBe('BAD_PATH')
    expect((await call(app, '/other', {}, 'POST')).status).toBe(405)
  })

  test('SPA fallback never overrides a matched route', async () => {
    const app = await ready({ spa: 'index.html' }, new Method({ path: '/dashboard' }).handler(({ response }) => response.success({ dashboard: true })))
    const res = await call(app, '/dashboard', { accept: 'text/html' })
    expect(res.status).toBe(200)
    expect(res.text).toBe('{"dashboard":true}')
    expect((await call(app, '/other', { accept: 'text/html' })).text).toBe('<h1>home</h1>')
    // Arquivo existente ainda vence uma rota de mesmo caminho (documentado no README).
    const shadow = await ready({}, new Method({ path: '/a.txt' }).handler(({ response }) => response.success({ route: true })))
    expect((await call(shadow, '/a.txt')).text).toBe('0123456789')
  })

  test('lastModified:false ignores date conditionals', async () => {
    const app = await ready({ lastModified: false })
    expect((await call(app, '/a.txt', { 'if-modified-since': MTIME.toUTCString() })).status).toBe(200)
    expect((await call(app, '/a.txt', { 'if-unmodified-since': new Date(0).toUTCString() })).status).toBe(200)
    expect((await call(app, '/a.txt', { range: 'bytes=0-1', 'if-range': MTIME.toUTCString() })).status).toBe(200)
  })

  test('SPA fallback', async () => {
    const app = await ready({ spa: 'index.html', maxAge: 31536000, immutable: true })
    const res = await call(app, '/deep/link', { accept: 'text/html,*/*' })
    expect(res.status).toBe(200)
    expect(res.text).toBe('<h1>home</h1>')
    // O shell HTML do fallback nunca herda o `immutable` dos assets.
    expect(res.header('cache-control')).toBe('no-cache')
    expect((await call(app, '/index.html')).header('cache-control')).toBe('public, max-age=31536000, immutable')
    const head = await call(app, '/deep/link', { accept: 'text/html' }, 'HEAD')
    expect(head.status).toBe(200)
    expect(head.text).toBe('')
    expect(head.header('content-length')).toBe('13')
    const custom = await call(await ready({ spa: 'index.html', spaCacheControl: 'no-store' }), '/x', { accept: 'text/html' })
    expect(custom.header('cache-control')).toBe('no-store')
    const missing = await call(await ready({ spa: 'missing.html' }), '/x/y', { accept: 'text/html' })
    expect(missing.status).toBe(404)
    expect(JSON.parse(missing.text).code).toBe('ROUTE_NOT_FOUND')
    expect((await call(await ready({ spa: '.env' }), '/x/y', { accept: 'text/html' })).status).toBe(404)
    expect((await call(await ready({ spa: 'index.html', prefix: '/app' }), '/app/x/y', { accept: 'text/html' })).text).toBe('<h1>home</h1>')
    for (const [url, accept] of <[string, string][]>[['/missing.js', 'text/html'], ['/deep/link', 'application/json'], ['/deep/link', ''], ['/.git/config', 'text/html'], ['/%E0%A4%A', 'text/html']]) {
      const res = await call(app, url, accept ? { accept } : {})
      expect(res.status).toBe(404)
      expect(JSON.parse(res.text).code).toBe('ROUTE_NOT_FOUND')
    }
  })
})

// Só o duplo encoding decodifica para um segmento literal válido (miss); o resto é 400.
const MISS_PATHS = new Set(['/%252e%252e/outside-secret.txt'])

describe('security', () => {
  test.each([
    '/../outside-secret.txt',
    '/%2e%2e/outside-secret.txt',
    '/..%2foutside-secret.txt',
    '/%2e%2e%2foutside-secret.txt',
    '/..%5coutside-secret.txt',
    '/a.txt%00',
    '/%E0%A4%A',
    '/%252e%252e/outside-secret.txt',
    '/dir/../../outside-secret.txt'
  ])('%s never leaks', async (url) => {
    for (const fallthrough of [true, false]) {
      const res = await call(await ready({ fallthrough }), url)
      const expected = fallthrough ? [404, 'ROUTE_NOT_FOUND'] : (MISS_PATHS.has(url) ? [404, 'FILE_NOT_FOUND'] : [400, 'BAD_PATH'])
      expect([res.status, JSON.parse(res.text).code]).toEqual(expected)
      expect(res.text).not.toContain(SECRET)
    }
  })

  test('symlinks', async () => {
    const app = await ready()
    expect((await call(app, '/out')).status).toBe(404)
    expect((await call(app, '/in')).text).toBe('0123456789')
    expect((await call(await ready({ followSymlinks: true }), '/out')).text).toBe(SECRET)
  })

  test('dotfiles policy', async () => {
    expect((await call(await ready(), '/.env')).status).toBe(404)
    expect((await call(await ready({ dotfiles: 'deny' }), '/.env')).status).toBe(403)
    // Rota casada: nem o 403 de dotfile nem o 301 de diretório passam por cima dela.
    const routedApp = await ready({ dotfiles: 'deny' },
      new Method({ path: '/.well-known/x' }).handler(({ response }) => response.success({ wellKnown: true })),
      new Method({ path: '/dir' }).handler(({ response }) => response.success({ dirRoute: true })))
    const wellKnown = await call(routedApp, '/.well-known/x')
    expect(wellKnown.status).toBe(200)
    expect(wellKnown.text).toContain('wellKnown')
    const dirRoute = await call(routedApp, '/dir')
    expect(dirRoute.status).toBe(200)
    expect(dirRoute.text).toContain('dirRoute')
    expect((await call(await ready({ dotfiles: 'allow' }), '/.env')).text).toBe('SECRET=1')
  })

  test('StaticFile helpers', async () => {
    expect(StaticFile.segments('/a/./b//c')).toEqual(['a', 'b', 'c'])
    expect(StaticFile.segments('/%00')).toBeUndefined()
    expect(StaticFile.contains('/r/', '/r/x')).toBe(true)
    expect(StaticFile.contains('/r', '/rx')).toBe(false)
    const missing = new StaticFile(path.join(base, 'nope'))
    expect(await missing.realRoot()).toBeUndefined()
    expect(await missing.resolve('/a.txt')).toEqual({ type: 'miss', segments: ['a.txt'] })
    expect(await new StaticFile(root).resolve('/a.txt')).toMatchObject({ type: 'file' })
  })
})

describe('conditional requests', () => {
  let app: App
  let etag: string
  beforeAll(async () => {
    app = await ready()
    etag = (await call(app, '/a.txt')).header('etag')!
  })

  test('If-None-Match', async () => {
    for (const value of [etag, `"x", ${etag}`, '*', etag.slice(2)]) {
      const res = await call(app, '/a.txt', { 'if-none-match': value })
      expect(res.status).toBe(304)
      expect(res.text).toBe('')
      expect(res.header('etag')).toBe(etag)
      expect(res.header('content-length')).toBeNull()
    }
    expect((await call(app, '/a.txt', { 'if-none-match': '"stale"' })).status).toBe(200)
    // If-None-Match tem precedência sobre If-Modified-Since.
    expect((await call(app, '/a.txt', { 'if-none-match': '"stale"', 'if-modified-since': MTIME.toUTCString() })).status).toBe(200)
  })

  test('If-Modified-Since', async () => {
    expect((await call(app, '/a.txt', { 'if-modified-since': MTIME.toUTCString() })).status).toBe(304)
    expect((await call(app, '/a.txt', { 'if-modified-since': new Date(MTIME.getTime() + 5000).toUTCString() })).status).toBe(304)
    expect((await call(app, '/a.txt', { 'if-modified-since': new Date(MTIME.getTime() - 5000).toUTCString() })).status).toBe(200)
    expect((await call(app, '/a.txt', { 'if-modified-since': 'garbage' })).status).toBe(200)
    expect((await call(app, '/a.txt', { 'if-modified-since': new Date(Date.now() + 864e5).toUTCString() })).status).toBe(200)
  })

  test('If-Match and If-Unmodified-Since give 412', async () => {
    const strongApp = await ready({ etag: 'strong' })
    const strong = (await call(strongApp, '/a.txt')).header('etag')!
    expect(strong).toMatch(/^"a-[0-9a-f]+-[0-9a-f]+"$/)
    expect((await call(strongApp, '/a.txt', { 'if-match': strong })).status).toBe(200)
    expect((await call(strongApp, '/a.txt', { 'if-match': `"x", ${strong}` })).status).toBe(200)
    expect((await call(strongApp, '/a.txt', { 'if-match': '*' })).status).toBe(200)
    const failed = await call(strongApp, '/a.txt', { 'if-match': '"x"' })
    expect(failed.status).toBe(412)
    expect(JSON.parse(failed.text).code).toBe('PRECONDITION_FAILED')
    // Comparação forte: um ETag fraco nunca satisfaz If-Match.
    expect((await call(app, '/a.txt', { 'if-match': etag })).status).toBe(412)
    expect((await call(await ready({ etag: false }), '/a.txt', { 'if-match': '"x"' })).status).toBe(412)
    expect((await call(app, '/a.txt', { 'if-unmodified-since': new Date(MTIME.getTime() - 5000).toUTCString() })).status).toBe(412)
    expect((await call(app, '/a.txt', { 'if-unmodified-since': MTIME.toUTCString() })).status).toBe(200)
    expect((await call(app, '/a.txt', { 'if-unmodified-since': 'garbage' })).status).toBe(200)
    // If-Match presente: If-Unmodified-Since é ignorado.
    expect((await call(app, '/a.txt', { 'if-match': '*', 'if-unmodified-since': new Date(0).toUTCString() })).status).toBe(200)
  })

  test('304 carries no body metadata', async () => {
    const res = await call(app, '/a.txt', { 'if-none-match': etag })
    expect(res.header('content-type')).toBeNull()
    expect(res.header('last-modified')).toBeNull()
    expect(res.header('accept-ranges')).toBeNull()
    expect(res.header('cache-control')).toBe('public, max-age=0')
    expect(res.header('content-length')).toBeNull()
    expect(res.header('etag')).toBe(etag)
    expect(res.text).toBe('')
  })

  test('StaticConditional unit', () => {
    const v = { mtime: MTIME }
    expect(StaticConditional.etag({ size: 255, mtimeMs: 16.7 }, '-br')).toBe('W/"ff-10-br"')
    expect(StaticConditional.etag({ size: 255, mtimeMs: 16.7, ino: 17 }, '', true)).toBe('"ff-10-11"')
    expect(StaticConditional.etag({ size: 255, mtimeMs: 16.7 }, '', true)).toBe('"ff-10-0"')
    expect(StaticConditional.isFresh({ 'if-none-match': '"a"' }, v)).toBe(false)
    expect(StaticConditional.isFresh({}, v)).toBe(false)
    expect(StaticConditional.ifRangeMatches(undefined, v)).toBe(true)
    expect(StaticConditional.ifRangeMatches('"a"', { etag: '"a"', mtime: MTIME })).toBe(true)
    expect(StaticConditional.ifRangeMatches('W/"a"', { etag: 'W/"a"', mtime: MTIME })).toBe(false)
    expect(StaticConditional.ifRangeMatches(MTIME.toUTCString(), v)).toBe(true)
    // Last-Modified fraco (< 1 s) ou não enviado: a forma de data nunca casa.
    const now = new Date(Math.floor(Date.now() / 1000) * 1000)
    expect(StaticConditional.ifRangeMatches(now.toUTCString(), { mtime: now })).toBe(false)
    expect(StaticConditional.ifRangeMatches(MTIME.toUTCString(), {})).toBe(false)
    expect(StaticConditional.isFresh({ 'if-modified-since': MTIME.toUTCString() }, {})).toBe(false)
    expect(StaticConditional.preconditionFailed({ 'if-unmodified-since': new Date(0).toUTCString() }, {})).toBe(false)
  })
})

describe('range requests', () => {
  let app: App
  beforeAll(async () => { app = await ready() })

  test('StaticRange.parse', () => {
    expect(StaticRange.parse(undefined, 10)).toEqual({ type: 'none' })
    expect(StaticRange.parse('bytes=0-0', 10)).toEqual({ type: 'range', start: 0, end: 0 })
    expect(StaticRange.parse('bytes=5-', 10)).toEqual({ type: 'range', start: 5, end: 9 })
    expect(StaticRange.parse('bytes=2-99', 10)).toEqual({ type: 'range', start: 2, end: 9 })
    expect(StaticRange.parse('bytes=-3', 10)).toEqual({ type: 'range', start: 7, end: 9 })
    expect(StaticRange.parse('bytes=-30', 10)).toEqual({ type: 'range', start: 0, end: 9 })
    // Dígitos além de MAX_SAFE_INTEGER: first-pos enorme é insatisfazível; last-pos enorme é limitado a size-1.
    expect(StaticRange.parse('bytes=99999999999999999999-', 10)).toEqual({ type: 'unsatisfiable' })
    expect(StaticRange.parse('bytes=2-99999999999999999999', 10)).toEqual({ type: 'range', start: 2, end: 9 })
    expect(StaticRange.parse('bytes=-0', 10)).toEqual({ type: 'unsatisfiable' })
    expect(StaticRange.parse('bytes=10-', 10)).toEqual({ type: 'unsatisfiable' })
    expect(StaticRange.parse('bytes=0-1', 0)).toEqual({ type: 'unsatisfiable' })
    expect(StaticRange.parse('bytes=-1', 0)).toEqual({ type: 'unsatisfiable' })
    expect(StaticRange.parse('bytes=5-2', 10)).toEqual({ type: 'none' })
    expect(StaticRange.parse('bytes=-', 10)).toEqual({ type: 'none' })
    expect(StaticRange.parse('bytes=0-1,3-4', 10)).toEqual({ type: 'none' })
    expect(StaticRange.parse('items=0-1', 10)).toEqual({ type: 'none' })
    expect(StaticRange.parse('garbage', 10)).toEqual({ type: 'none' })
    expect(StaticRange.contentRange(10)).toBe('bytes */10')
  })

  test('206, 416 and ignored ranges', async () => {
    const part = await call(app, '/a.txt', { range: 'bytes=2-4' })
    expect(part.status).toBe(206)
    expect(part.text).toBe('234')
    expect(part.header('content-range')).toBe('bytes 2-4/10')
    expect(part.header('content-length')).toBe('3')
    expect((await call(app, '/a.txt', { range: 'bytes=-3' })).text).toBe('789')
    const bad = await call(app, '/a.txt', { range: 'bytes=20-' })
    expect(bad.status).toBe(416)
    expect(bad.header('content-range')).toBe('bytes */10')
    expect((await call(app, '/empty.txt', { range: 'bytes=0-' })).status).toBe(416)
    expect((await call(app, '/a.txt', { range: 'bytes=0-1,3-4' })).status).toBe(200)
  })

  test('If-Range', async () => {
    const etag = (await call(app, '/a.txt')).header('etag')!
    // ETag fraco (padrão) nunca casa com If-Range: só a forma de data funciona.
    expect((await call(app, '/a.txt', { range: 'bytes=0-1', 'if-range': etag })).status).toBe(200)
    const strongApp = await ready({ etag: 'strong' })
    const strong = (await call(strongApp, '/a.txt')).header('etag')!
    expect((await call(strongApp, '/a.txt', { range: 'bytes=0-1', 'if-range': strong })).status).toBe(206)
    expect((await call(strongApp, '/a.txt', { range: 'bytes=0-1', 'if-range': '"other"' })).status).toBe(200)
    // If-Range que não casa: o 416 vira o 200 completo.
    const full = await call(app, '/a.txt', { range: 'bytes=20-', 'if-range': new Date(0).toUTCString() })
    expect(full.status).toBe(200)
    expect(full.text).toBe('0123456789')
    expect((await call(app, '/a.txt', { range: 'bytes=0-1', 'if-range': MTIME.toUTCString() })).status).toBe(206)
    expect((await call(app, '/a.txt', { range: 'bytes=0-1', 'if-range': new Date(0).toUTCString() })).status).toBe(200)
  })

  test('file removed or swapped between resolve and open', async () => {
    const file = path.join(root, 'gone.txt')
    await writeFile(file, 'bye')
    const server = new StaticServer({ root })
    const lookup = await server.files.resolve('/gone.txt')
    const resolve = spyOn(server.files, 'resolve').mockResolvedValue(lookup)
    try {
      const app = await ready()
      const request = makeRequest(app, '/gone.txt', {})
      // Trocado (outro inode): nunca serve o arquivo novo.
      await writeFile(`${file}.tmp`, 'new')
      await rename(`${file}.tmp`, file)
      expect(await server.handle(request, new (app.classes.get(AsterResponse))())).toBeUndefined()
      // Removido: miss limpo (fallthrough) em vez de erro no meio do stream.
      await unlink(file)
      expect(await server.handle(request, new (app.classes.get(AsterResponse))())).toBeUndefined()
    } finally {
      resolve.mockRestore()
    }
  })

  test.skipIf(!existsSync('/proc/self/fd'))('file descriptors are closed on every path', async () => {
    const strongApp = await ready({ etag: 'strong' })
    const tag = (await call(app, '/a.txt')).header('etag')!
    const count = async () => (await readdir('/proc/self/fd')).length
    const batch = async () => {
      await call(app, '/a.txt', { 'if-none-match': tag })
      await call(strongApp, '/a.txt', { 'if-match': '"x"' })
      await call(app, '/a.txt', { range: 'bytes=20-' })
      await call(app, '/empty.txt')
      await call(app, '/a.txt', { range: 'bytes=1-2' })
      await call(app, '/a.txt', {}, 'HEAD')
    }
    await batch()
    const before = await count()
    for (let i = 0; i < 20; i++) await batch()
    // Corpo cancelado num servidor real: o ReadStream fecha o fd no abort.
    const real = new AsterFlow({ driver: adapters.node }).use(staticPlugin, { root })
    await real.listen({ port: 0, host: '127.0.0.1' })
    try {
      for (let i = 0; i < 5; i++) {
        const res = await fetch(`${httpUrl(real.driver.server as HttpServer)}/a.txt`)
        await res.body?.cancel()
      }
    } finally {
      await real.close()
    }
    // Espera por polling (não um sleep fixo) os ReadStreams cancelados fecharem os fds.
    for (let i = 0; i < 100 && (await count()) > before; i++) await Bun.sleep(10)
    expect(await count()).toBeLessThanOrEqual(before)
  })
})

describe('precompressed', () => {
  let app: App
  beforeAll(async () => { app = await ready({ precompressed: true }) })

  test('picks the variant by Accept-Encoding', async () => {
    const br = await call(app, '/a.txt', { 'accept-encoding': 'gzip, br' })
    expect(br.header('content-encoding')).toBe('br')
    expect(br.text).toBe('BROTLI')
    expect(br.header('content-length')).toBe('6')
    expect(br.header('content-type')).toBe('text/plain; charset=utf-8')
    expect(br.header('vary')).toBe('Accept-Encoding')
    expect(br.header('etag')).toEndWith('-br"')
    const gz = await call(app, '/a.txt', { 'accept-encoding': 'br;q=0, gzip' })
    expect(gz.header('content-encoding')).toBe('gzip')
    expect(gunzipSync(gz.bytes).toString()).toBe('0123456789')
    const plain = await call(app, '/a.txt')
    expect(plain.header('content-encoding')).toBeNull()
    expect(plain.header('vary')).toBe('Accept-Encoding')
    expect((await call(app, '/a.txt', { 'accept-encoding': '*' })).header('content-encoding')).toBe('br')
    expect((await call(app, '/a.txt', { 'accept-encoding': 'identity, *;q=0' })).header('content-encoding')).toBeNull()
    expect((await call(app, '/only.css', { 'accept-encoding': 'br' })).header('content-encoding')).toBeNull()
  })

  test('array config and disabled', async () => {
    const gzOnly = await ready({ precompressed: ['gzip'], setHeaders: () => {} })
    expect((await call(gzOnly, '/a.txt', { 'accept-encoding': 'br, gzip' })).header('content-encoding')).toBe('gzip')
    expect((await call(await ready(), '/a.txt', { 'accept-encoding': 'br' })).header('content-encoding')).toBeNull()
    expect(StaticServer.acceptsEncoding(StaticServer.parseAcceptEncoding(undefined), 'br')).toBe(false)
    expect(StaticServer.acceptsEncoding(StaticServer.parseAcceptEncoding('br;q=0, br, *'), 'br')).toBe(false)
  })

  test('conditional and range requests on a variant', async () => {
    const tag = (await call(app, '/a.txt', { 'accept-encoding': 'br' })).header('etag')!
    expect((await call(app, '/a.txt', { 'accept-encoding': 'br', 'if-none-match': tag })).status).toBe(304)
    expect((await call(app, '/a.txt', { 'if-none-match': tag })).status).toBe(200)
    const part = await call(app, '/a.txt', { 'accept-encoding': 'br', range: 'bytes=0-1' })
    expect(part.status).toBe(206)
    expect(part.text).toBe('BR')
    expect(part.header('content-range')).toBe('bytes 0-1/6')
    const strongApp = await ready({ precompressed: true, etag: 'strong' })
    const strong = (await call(strongApp, '/a.txt', { 'accept-encoding': 'br' })).header('etag')!
    expect(strong).toEndWith('-br"')
    expect((await call(strongApp, '/a.txt', { 'accept-encoding': 'br', range: 'bytes=0-1', 'if-range': strong })).text).toBe('BR')
    // A tag forte da variante não vale para a representação sem codificação.
    expect((await call(strongApp, '/a.txt', { 'if-match': strong })).status).toBe(412)
    const head = await call(app, '/a.txt', { 'accept-encoding': 'br' }, 'HEAD')
    expect(head.status).toBe(200)
    expect(head.text).toBe('')
    expect(head.header('content-length')).toBe('6')
    expect(head.header('content-encoding')).toBe('br')
  })

  test('falls back to the original when the variant fails to open', async () => {
    class Flaky extends StaticServer {
      protected override async open(file: Parameters<StaticServer['open']>[0]) {
        return file.path.endsWith('.br') ? undefined : await super.open(file)
      }
    }
    const server = new Flaky({ root, precompressed: true })
    const app = await ready()
    const request = makeRequest(app, '/a.txt', { 'accept-encoding': 'br' })
    const out = await server.handle(request, new (app.classes.get(AsterResponse))())
    expect(out).toBeDefined()
    expect(out!.getHeader('Content-Encoding')).toBeUndefined()
    expect(out!.getHeader('ETag')).not.toEndWith('-br"')
    const web = out!.toResponse({ method: 'GET' })
    expect(web.status).toBe(200)
    expect(web.headers.get('content-length')).toBe('10')
    expect(await web.text()).toBe('0123456789')
  })

  test('appends to an existing Vary header', async () => {
    const server = new StaticServer({ root, precompressed: true })
    const app = await ready()
    const request = makeRequest(app, '/a.txt', {})
    const response = new (app.classes.get(AsterResponse))()
    response.setHeader('Vary', 'Origin')
    const out = await server.handle(request, response)
    expect(out?.getHeader('Vary')).toBe('Origin, Accept-Encoding')
  })
})

describe('lifecycle', () => {
  test('missing root warns and misses', async () => {
    warn.mockClear()
    const app = await ready({ root: path.join(base, 'nope') })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('does not exist'), expect.anything())
    expect((await call(app, '/a.txt')).status).toBe(404)
  })

  test('empty root throws', async () => {
    const app = makeApp({ root: '' })
    await expect(Reflect.apply(app.listen, app, [{}])).rejects.toBeInstanceOf(StaticError)
    const again = makeApp({ root: '' })
    await expect(Reflect.apply(again.listen, again, [{}])).rejects.toMatchObject({ code: 'ROOT_REQUIRED' })
    expect(() => new StaticServer({ root: '' })).toThrow(StaticError)
  })

  test('exports', () => {
    expect(defaultExport).toBe(staticPlugin)
    expect(DEFAULT_CONFIG.index).toEqual(['index.html'])
    expect(MimeTypes.lookup('.PNG')).toBe('image/png')
    expect(MimeTypes.lookup('zzz')).toBe('application/octet-stream')
    expect(MimeTypes.withCharset('text/html; charset=latin1')).toBe('text/html; charset=latin1')
    expect(MimeTypes.withCharset('image/png')).toBe('image/png')
    expect(StaticServer.for({ root })).toBeInstanceOf(StaticServer)
  })
})

const httpUrl = (server: HttpServer) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`

/** Monta o app de teste (dois mounts do plugin) sobre o driver tipado de cada adapter. */
const withStatic = <D extends typeof adapters[keyof typeof adapters]>(driver: D) => new AsterFlow({ driver })
  .use(staticPlugin, { root, prefix: '/static' })
  .use(staticPlugin, { root, prefix: '/pre', precompressed: true })

// Servidores reais (porta 0): cada adapter envia o stream do descritor pelo seu transporte.
const targets: { name: string, start(): Promise<{ origin: string, close(): Promise<void> }> }[] = [
  {
    name: 'node',
    async start() {
      const app = withStatic(adapters.node)
      await app.listen({ port: 0, host: '127.0.0.1' })
      return { origin: httpUrl(app.driver.server as HttpServer), close: () => app.close() }
    }
  },
  {
    name: 'express',
    async start() {
      const app = withStatic(adapters.express)
      await app.listen(express(), [0, '127.0.0.1'])
      return { origin: httpUrl(app.driver.server as HttpServer), close: () => app.close() }
    }
  },
  {
    name: 'fastify',
    async start() {
      const app = withStatic(adapters.fastify)
      await app.listen(fastify(), { port: 0, host: '127.0.0.1' }, () => {})
      return { origin: httpUrl(app.driver.server as HttpServer), close: () => app.close() }
    }
  },
  {
    name: 'bun',
    async start() {
      const app = withStatic(adapters.bun)
      await app.listen({ port: 0, hostname: '127.0.0.1' })
      return { origin: (app.driver.server as { url: URL }).url.origin, close: () => app.close() }
    }
  }
]

describe.each(targets)('real $name server', (target) => {
  test('200, 206, 304 and HEAD over HTTP', async () => {
    const app = await target.start()
    const { origin } = app
    try {
      const url = `${origin}/static/a.txt`
      const full = await fetch(url)
      expect(full.status).toBe(200)
      expect(await full.text()).toBe('0123456789')
      // Bun.serve envia um ReadableStream em chunked e descarta o Content-Length (pedido ao core).
      // Quando o core mantiver o Content-Length no Bun, este ramo falha e o skip deve sair.
      if (target.name !== 'bun') expect(full.headers.get('content-length')).toBe('10')
      else expect(full.headers.get('transfer-encoding') === 'chunked' || full.headers.get('content-length') === null).toBe(true)
      const part = await fetch(url, { headers: { range: 'bytes=1-2' } })
      expect(part.status).toBe(206)
      expect(await part.text()).toBe('12')
      const cached = await fetch(url, { headers: { 'if-none-match': full.headers.get('etag')! } })
      expect(cached.status).toBe(304)
      expect(cached.headers.get('content-type')).toBeNull()
      expect(cached.headers.get('content-length')).toBeNull()
      expect(cached.headers.get('etag')).toBe(full.headers.get('etag'))
      expect(cached.headers.get('cache-control')).toBe('public, max-age=0')
      const head = await fetch(url, { method: 'HEAD' })
      expect(head.status).toBe(200)
      expect(await head.text()).toBe('')
      expect(head.headers.get('content-length')).toBe('10')
      const br = await fetch(`${origin}/pre/a.txt`, { headers: { 'accept-encoding': 'br' }, decompress: false } as RequestInit) // `decompress` é opção só do fetch do Bun
      expect(br.headers.get('content-encoding')).toBe('br')
      expect(Buffer.from(await br.arrayBuffer()).toString()).toBe('BROTLI')
      const bad = await fetch(url, { headers: { range: 'bytes=20-' } })
      expect(bad.status).toBe(416)
      expect(bad.headers.get('content-range')).toBe('bytes */10')
      await bad.text()
      expect((await stat(path.join(root, 'a.txt'))).size).toBe(10)
    } finally {
      await app.close()
    }
  })
})
