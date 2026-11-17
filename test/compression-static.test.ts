import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { AsterFlow, Logger, type AnyAsterflow } from '../core/src/index'
import { Adapter, Runtime } from '../packages/adapter/src/index'
import { Request, type AsterRequest } from '../packages/request/src/index'
import type { AsterResponse } from '../packages/response/src/index'
import { compressionPlugin } from '../plugins/compression/src/index'
import { staticPlugin, type StaticConfig } from '../plugins/static/src/index'

// Interop @asterflow/static + @asterflow/compression: variantes pré-comprimidas,
// Range (206/416), 304 condicionais e HEAD nunca são recodificados, nas duas ordens de registro.

const JS = `export const items = ${JSON.stringify(Array.from({ length: 300 }, (_, i) => ({ id: i })))}\n`
const JS_BR = zlib.brotliCompressSync(JS)
const JS_GZ = zlib.gzipSync(JS)
const CSS = 'body { color: red; margin: 0; padding: 0 }\n'.repeat(200)

let root: string
let warn: ReturnType<typeof spyOn<Logger, 'warn'>>

beforeAll(async () => {
  warn = spyOn(Logger.prototype, 'warn').mockImplementation(() => {})
  root = await mkdtemp(path.join(os.tmpdir(), 'aster-compression-static-'))
  await writeFile(path.join(root, 'app.js'), JS)
  await writeFile(path.join(root, 'app.js.br'), JS_BR)
  await writeFile(path.join(root, 'app.js.gz'), JS_GZ)
  await writeFile(path.join(root, 'style.css'), CSS)
})

afterAll(async () => {
  warn.mockRestore()
  await rm(root, { recursive: true, force: true })
})

type Order = 'static-first' | 'compression-first'

async function build(order: Order): Promise<AnyAsterflow> {
  // ETag forte: o If-Range só casa com o ETag original, nunca com o enfraquecido.
  const config: StaticConfig = { root, precompressed: true, etag: 'strong' }
  const app: AnyAsterflow = new AsterFlow({ driver: new Adapter({ runtime: Runtime.Node, listen: () => {} }) })
  if (order === 'static-first') app.use(staticPlugin, config).use(compressionPlugin)
  else app.use(compressionPlugin).use(staticPlugin, config)
  await Reflect.apply(app.listen, app, [{}])
  return app
}

async function call(app: AnyAsterflow, url: string, headers: Record<string, string> = {}, method = 'GET') {
  const Ctor = app.classes.get(Request)
  const request = new Ctor({} as never, {
    getBody: () => undefined,
    getHeaders: () => headers,
    getMethod: () => method,
    getPathname: () => url
  }) as AsterRequest
  const response = await app.driver.dispatch(request as never, (r) => r) as AsterResponse
  const web = response.toResponse({ method })
  const bytes = new Uint8Array(await web.arrayBuffer())
  return { status: web.status, bytes, header: (name: string) => web.headers.get(name) }
}

describe.each<Order>(['static-first', 'compression-first'])('static + compression (%s)', (order) => {
  let app: AnyAsterflow
  beforeAll(async () => { app = await build(order) })

  test.each([
    ['br', JS_BR],
    ['gzip', JS_GZ]
  ] as const)('precompressed %s variant is sent byte-for-byte', async (encoding, file) => {
    const res = await call(app, '/app.js', { 'accept-encoding': encoding })
    expect(res.status).toBe(200)
    expect(res.header('content-encoding')).toBe(encoding)
    expect(res.header('content-length')).toBe(String(file.byteLength))
    expect(Buffer.from(res.bytes).equals(file)).toBe(true)
    // Strong ETag do static (com sufixo da variante): não enfraquecido pela compressão.
    expect(res.header('etag')).toMatch(/^"[^"]+"$/)
    expect(res.header('accept-ranges')).toBe('bytes')
    expect(res.header('vary')).toBe('Accept-Encoding')
    const decoded = encoding === 'br' ? zlib.brotliDecompressSync(res.bytes) : zlib.gunzipSync(res.bytes)
    expect(decoded.toString()).toBe(JS)
  })

  test('HEAD of a precompressed variant keeps its headers and Content-Length', async () => {
    const res = await call(app, '/app.js', { 'accept-encoding': 'br' }, 'HEAD')
    expect(res.status).toBe(200)
    expect(res.bytes.byteLength).toBe(0)
    expect(res.header('content-encoding')).toBe('br')
    expect(res.header('content-length')).toBe(String(JS_BR.byteLength))
    const get = await call(app, '/app.js', { 'accept-encoding': 'br' })
    for (const name of ['vary', 'etag', 'accept-ranges']) expect(res.header(name)).toBe(get.header(name))
  })

  test('file without variant is compressed on the fly', async () => {
    const res = await call(app, '/style.css', { 'accept-encoding': 'gzip' })
    expect(res.status).toBe(200)
    expect(res.header('content-encoding')).toBe('gzip')
    expect(res.header('accept-ranges')).toBe('none')
    expect(res.header('etag')).toMatch(/^W\/"/)
    expect(res.header('vary')).toBe('Accept-Encoding')
    expect(zlib.gunzipSync(res.bytes).toString()).toBe(CSS)
  })

  test('HEAD mirrors the GET coding headers without a body', async () => {
    const headers = { 'accept-encoding': 'gzip' }
    const get = await call(app, '/style.css', headers)
    const head = await call(app, '/style.css', headers, 'HEAD')
    expect(head.status).toBe(200)
    expect(head.bytes.byteLength).toBe(0)
    for (const name of ['content-encoding', 'vary', 'etag', 'accept-ranges']) expect(head.header(name)).toBe(get.header(name))
    expect(head.header('content-length')).toBeNull()
  })

  test('HEAD without Accept-Encoding stays identity with Content-Length', async () => {
    const res = await call(app, '/style.css', {}, 'HEAD')
    expect(res.header('content-encoding')).toBeNull()
    expect(res.header('content-length')).toBe(String(CSS.length))
    expect(res.header('vary')).toBe('Accept-Encoding')
  })

  test('Range returns 206 with the raw identity slice', async () => {
    const res = await call(app, '/style.css', { 'accept-encoding': 'gzip', range: 'bytes=0-9' })
    expect(res.status).toBe(206)
    expect(res.header('content-encoding')).toBeNull()
    expect(res.header('content-range')).toBe(`bytes 0-9/${CSS.length}`)
    expect(res.header('content-length')).toBe('10')
    expect(res.header('vary')).toBe('Accept-Encoding')
    expect(new TextDecoder().decode(res.bytes)).toBe(CSS.slice(0, 10))
  })

  test('unsatisfiable Range returns 416 unencoded', async () => {
    const res = await call(app, '/style.css', { 'accept-encoding': 'gzip', range: 'bytes=99999-' })
    expect(res.status).toBe(416)
    expect(res.header('content-encoding')).toBeNull()
    expect(res.header('content-range')).toBe(`bytes */${CSS.length}`)
    expect(JSON.parse(new TextDecoder().decode(res.bytes))).toBeObject()
  })

  test('If-Range with the weakened ETag falls back to a full 200', async () => {
    const first = await call(app, '/style.css', { 'accept-encoding': 'gzip' })
    const res = await call(app, '/style.css', { 'accept-encoding': 'gzip', range: 'bytes=0-9', 'if-range': first.header('etag')! })
    expect(res.status).toBe(200)
    expect(res.header('content-range')).toBeNull()
    expect(zlib.gunzipSync(res.bytes).toString()).toBe(CSS)
  })

  test('If-Range with the original strong ETag yields an identity 206', async () => {
    const identity = await call(app, '/style.css')
    const etag = identity.header('etag')!
    expect(etag).toMatch(/^"/)
    const res = await call(app, '/style.css', { 'accept-encoding': 'gzip', range: 'bytes=0-9', 'if-range': etag })
    expect(res.status).toBe(206)
    expect(res.header('content-encoding')).toBeNull()
    expect(new TextDecoder().decode(res.bytes)).toBe(CSS.slice(0, 10))
  })

  test.each([['strong', false], ['weakened', true], ['listed', true]] as const)('If-None-Match with the %s ETag returns an empty 304', async (form, weak) => {
    const identity = await call(app, '/style.css')
    const strong = identity.header('etag')!
    const etag = form === 'strong' ? strong : form === 'weakened' ? `W/${strong}` : `"other", ${strong}, W/${strong}`
    const res = await call(app, '/style.css', { 'accept-encoding': 'gzip', 'if-none-match': etag })
    expect(res.status).toBe(304)
    expect(res.bytes.byteLength).toBe(0)
    expect(res.header('content-encoding')).toBeNull()
    // Mesmo ETag que o 200 guardado pelo cliente (forte = identity/variante; W/ = gzip on-the-fly).
    expect(res.header('etag')).toBe(weak ? `W/${strong}` : strong)
    expect(res.header('vary')).toBe('Accept-Encoding')
  })

  test('304 without Accept-Encoding keeps the strong ETag', async () => {
    const identity = await call(app, '/style.css')
    const strong = identity.header('etag')!
    const res = await call(app, '/style.css', { 'if-none-match': strong })
    expect(res.status).toBe(304)
    expect(res.header('etag')).toBe(strong)
    // RFC 9110 §15.4.5: o 304 leva o mesmo Vary do 200 correspondente, mesmo sem coding negociado.
    expect(identity.header('vary')).toBe('Accept-Encoding')
    expect(res.header('vary')).toBe(identity.header('vary'))
  })

  test('If-None-Match on a precompressed variant returns 304 without re-encoding', async () => {
    const first = await call(app, '/app.js', { 'accept-encoding': 'br' })
    const res = await call(app, '/app.js', { 'accept-encoding': 'br', 'if-none-match': first.header('etag')! })
    expect(res.status).toBe(304)
    expect(res.bytes.byteLength).toBe(0)
    expect(res.header('content-encoding')).toBeNull()
    expect(res.header('etag')).toBe(first.header('etag'))
    expect(res.header('vary')).toBe(first.header('vary'))
    expect(res.header('vary')).toBe('Accept-Encoding')
  })
})
