import { afterEach, beforeEach, describe, expect, spyOn, test, type Mock } from 'bun:test'
import { PassThrough, Readable } from 'node:stream'
import type { ServerResponse } from 'node:http'
import zlib from 'node:zlib'
import { z } from 'zod'
import { AsterFlow, Logger, type AnyAsterflow } from '../core/src/index'
import { Adapter, Runtime } from '../packages/adapter/src/index'
import { Plugin } from '../packages/plugin/src/index'
import { Request } from '../packages/request/src/index'
import { AsterResponse } from '../packages/response/src/index'
import { Method, type AnyRouter } from '../packages/router/src/index'
import defaultExport, {
  AcceptEncoding,
  CompressibleType,
  Compressor,
  compressionPlugin,
  type CompressionOptions,
  type Encoding
} from '../plugins/compression/src/index'

const driver = new Adapter({ runtime: Runtime.Bun, listen: () => {} })
const BIG = { items: Array.from({ length: 200 }, (_, i) => ({ id: i, name: `item-${i}` })) }
const BIG_JSON = JSON.stringify(BIG)
const TEXT = 'lorem ipsum dolor sit amet '.repeat(200)
const PRE_GZIPPED = new Uint8Array(zlib.gzipSync(TEXT))

let warn: Mock<Logger['warn']>
let error: Mock<Logger['error']>
let consoleError: Mock<typeof console.error>
beforeEach(() => {
  warn = spyOn(Logger.prototype, 'warn').mockImplementation(() => {})
  error = spyOn(Logger.prototype, 'error').mockImplementation(() => {})
  consoleError = spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  warn.mockRestore()
  error.mockRestore()
  consoleError.mockRestore()
})

async function* failing() {
  yield TEXT.slice(0, 1500)
  throw new Error('source down')
}

async function* chunks() {
  yield TEXT.slice(0, 1000)
  yield new TextEncoder().encode(TEXT.slice(1000))
}

const routes = (): AnyRouter[] => [
  new Method({ path: '/big' }).handler(({ response }) => response.success(BIG)),
  new Method({ path: '/small' }).handler(({ response }) => response.success({ ok: true })),
  new Method({ path: '/text' }).handler(({ response }) => response.setHeader('Content-Type', 'text/plain; charset=utf-8').send(TEXT)),
  new Method({ path: '/png' }).handler(({ response }) => response.setHeader('Content-Type', 'image/png').send(new Uint8Array(4096))),
  new Method({ path: '/bin' }).handler(({ response }) => response.setHeader('Content-Type', 'application/json').send(new TextEncoder().encode(BIG_JSON))),
  new Method({ path: '/empty' }).handler(({ response }) => response.setHeader('Content-Type', 'text/plain').send('')),
  new Method({ path: '/no-content' }).handler(({ response }) => response.status(204).send(undefined)),
  new Method({ path: '/not-modified' }).handler(({ response }) => response.status(304).send(BIG_JSON)),
  new Method({ path: '/partial' }).handler(({ response }) => response.status(206).setHeader('Content-Type', 'text/plain').send(TEXT)),
  new Method({ path: '/range' }).handler(({ response }) => response.setHeader('Content-Range', 'bytes 0-1/2').setHeader('Content-Type', 'text/plain').send(TEXT)),
  new Method({ path: '/unsatisfiable' }).handler(({ response }) => response.status(416).setHeader('Content-Type', 'text/plain').send(TEXT)),
  new Method({ path: '/pre-gzipped' }).handler(({ response }) => response.setHeader('Content-Encoding', 'gzip').setHeader('Content-Type', 'text/plain')
    .setHeader('ETag', '"pre"').setHeader('Accept-Ranges', 'bytes').send(PRE_GZIPPED)),
  new Method({ path: '/encoded' }).handler(({ response }) => response.setHeader('Content-Encoding', 'gzip').setHeader('Content-Type', 'text/plain').send(TEXT)),
  new Method({ path: '/identity' }).handler(({ response }) => response.setHeader('Content-Encoding', 'identity').setHeader('Content-Type', 'text/plain').send(TEXT)),
  new Method({ path: '/no-transform' }).handler(({ response }) => response.setHeader('Cache-Control', 'public, No-Transform').success(BIG)),
  new Method({ path: '/sse' }).handler(({ response }) => response.setHeader('Content-Type', 'text/event-stream').send(TEXT)),
  new Method({ path: '/etag' }).handler(({ response }) => response.setHeader('ETag', '"abc"').success(BIG)),
  // O core não roteia HEAD para handlers GET (404); rota explícita para exercitar o caminho HEAD.
  new Method({ path: '/head-etag', methods: ['get', 'head'] }).handler(({ response }) => response.setHeader('ETag', '"abc"').success(BIG)),
  new Method({ path: '/weak' }).handler(({ response }) => response.setHeader('ETag', 'W/"abc"').success(BIG)),
  new Method({ path: '/vary' }).handler(({ response }) => response.setHeader('Vary', 'Origin').success(BIG)),
  new Method({ path: '/vary-dup' }).handler(({ response }) => response.setHeader('Vary', 'accept-encoding').success(BIG)),
  new Method({ path: '/vary-star' }).handler(({ response }) => response.setHeader('Vary', '*').success(BIG)),
  new Method({ path: '/cookies' }).handler(({ response }) => response.setCookie('a', '1').setCookie('b', '2').setHeader('X-Custom', 'y').success(BIG)),
  new Method({ path: '/off' }).compression(false).handler(({ response }) => response.success(BIG)),
  new Method({ path: '/route' }).compression({ threshold: 0, encodings: ['gzip'] }).handler(({ response }) => response.success({ ok: true })),
  new Method({ path: '/route-empty' }).compression({}).handler(({ response }) => response.success({ ok: true })),
  new Method({ path: '/boom' }).handler(() => { throw new Error('x'.repeat(2000)) }),
  new Method({ path: '/gen' }).handler(({ response }) => response.stream(chunks(), { contentType: 'text/plain' })),
  new Method({ path: '/gen-len' }).handler(({ response }) => response.stream(chunks(), { contentType: 'text/plain', length: 10 })),
  new Method({ path: '/web' }).handler(({ response }) => response.stream(new Blob([TEXT]).stream(), { contentType: 'text/plain' })),
  new Method({ path: '/node' }).handler(({ response }) => response.stream(Readable.from([Buffer.from(TEXT)]), { contentType: 'text/plain' })),
  new Method({ path: '/blob' }).handler(({ response }) => response.stream(new Blob([TEXT], { type: 'text/plain' }))),
  new Method({ path: '/gen-big-len' }).handler(({ response }) => response.stream(chunks(), { contentType: 'text/plain', length: TEXT.length })),
  new Method({ path: '/gen-fail' }).handler(({ response }) => response.stream(failing(), { contentType: 'text/plain' })),
  new Method({ path: '/validated', schema: z.object({ name: z.string() }) }).handler(({ response }) => response.success({ ok: true })),
  new Method({ path: '/ndjson-forever' }).handler(({ response }) => response.stream(forever(), { contentType: 'application/x-ndjson' })),
  new Method({ path: '/vary-no-transform' }).handler(({ response }) => response.setHeader('Vary', 'Origin').setHeader('Cache-Control', 'no-transform').success(BIG)),
  new Method({ path: '/vary-not-modified' }).handler(({ response }) => response.setHeader('Vary', 'Origin').status(304).send(BIG_JSON)),
  new Method({ path: '/ranges', methods: ['get', 'head'] }).handler(({ response }) => response.setHeader('Accept-Ranges', 'bytes').setHeader('ETag', '"r"').success(BIG)),
  new Method({ path: '/route-zstd' }).compression({ encodings: ['zstd', 'gzip'] }).handler(({ response }) => response.success(BIG)),
  new Method({ path: '/revalidate' }).handler(({ response }) => response.status(304).setHeader('Content-Type', 'application/json').setHeader('ETag', '"rv"').send(undefined)),
  new Method({ path: '/blob-small' }).handler(({ response }) => response.stream(new Blob(['hi'], { type: 'text/plain' })))
]

async function* forever() {
  for (let i = 0; ; i++) {
    yield `${JSON.stringify({ i })}\n`
    await Promise.resolve()
  }
}

function makeApp(options?: CompressionOptions, extra: (app: AnyAsterflow) => void = () => {}): AnyAsterflow {
  const app: AnyAsterflow = new AsterFlow({ driver })
  extra(app)
  app.use(compressionPlugin, options)
  for (const route of routes()) app.controller(route)
  return app
}

const listen = async (app: AnyAsterflow) => {
  await Reflect.apply(app.listen, app, [{}])
  return app
}

interface Init { method?: string, headers?: Record<string, string> }

function makeRequest(app: AnyAsterflow, path: string, init: Init = {}) {
  const raw = new globalThis.Request(`http://local${path}`, init)
  const RequestClass = app.classes.get(Request)
  return new RequestClass<Runtime.Bun>(raw, {
    getBody: async () => undefined,
    getHeaders: () => Object.fromEntries(raw.headers),
    getMethod: () => raw.method,
    getPathname: () => new URL(raw.url).pathname
  })
}

async function call(app: AnyAsterflow, path: string, init: Init = {}) {
  const response = await (app.driver as Adapter<Runtime.Bun>).dispatch(makeRequest(app, path, init), (r) => r)
  if (!response) throw new Error('dispatch resolved undefined')
  const web = response.toResponse({ method: init.method })
  const bytes = new Uint8Array(await web.arrayBuffer())
  return { status: web.status, headers: web.headers, bytes }
}

const accept = (value: string, method?: string): Init => ({ method, headers: { 'accept-encoding': value } })

function decode(encoding: string | null, bytes: Uint8Array): string {
  const buf = Buffer.from(bytes)
  switch (encoding) {
  case 'br': return zlib.brotliDecompressSync(buf).toString()
  case 'gzip': return zlib.gunzipSync(buf).toString()
  case 'deflate': return zlib.inflateSync(buf).toString()
  case 'zstd': return (zlib as unknown as { zstdDecompressSync(b: Buffer): Buffer }).zstdDecompressSync(buf).toString()
  default: return buf.toString()
  }
}

describe('AcceptEncoding', () => {
  const all: Encoding[] = ['br', 'gzip', 'deflate', 'zstd']
  test.each([
    [undefined, 'identity'],
    ['', 'identity'],
    ['gzip', 'gzip'],
    ['GZIP', 'gzip'],
    ['x-gzip', 'gzip'],
    ['gzip;q=0, br', 'br'],
    ['gzip;q=0', 'identity'],
    ['*;q=0', null],
    ['*;q=0, identity', 'identity'],
    ['identity;q=0', null],
    ['*', 'br'],
    ['*;q=0.5', 'br'],
    ['gzip, br', 'br'],
    ['gzip;q=1, br;q=0.5', 'gzip'],
    ['deflate , gzip ; q=0.9', 'deflate'],
    ['gzip;q=abc, deflate', 'deflate'],
    ['gzip;q=2', 'identity'],
    ['gzip;q=0.5, identity', 'identity'],
    ['gzip;q=0.5, identity;q=0.5', 'gzip'],
    ['lz4', 'identity'],
    ['gzip;level=1', 'gzip'],
    [',, ;q=1, gzip', 'gzip'],
    ['zstd', 'zstd']
  ] as const)('%p → %p', (header, expected) => {
    expect(AcceptEncoding.negotiate(header, all)).toBe(expected)
  })

  test('parse keeps the highest q of repeated codings', () => {
    expect(AcceptEncoding.parse('gzip;q=0.2, gzip;q=0.8, br;q=0.123')).toEqual(new Map([['gzip', 0.8], ['br', 0.123]]))
    expect(AcceptEncoding.parse('gzip;q=0.1234').size).toBe(0)
  })

  test('parse is bounded in length and members', () => {
    const many = Array.from({ length: 100 }, (_, i) => `c${i}`).join(',')
    expect(AcceptEncoding.parse(many).size).toBe(AcceptEncoding.MAX_MEMBERS)
    expect(AcceptEncoding.parse(`${' '.repeat(AcceptEncoding.MAX_LENGTH)}, gzip`).size).toBe(0)
    expect(AcceptEncoding.parse(`${'x'.repeat(AcceptEncoding.MAX_LENGTH + 5)}`).size).toBe(0)
  })

  test('a member straddling MAX_LENGTH is dropped, not truncated', () => {
    const straddle = `gzip${' '.repeat(AcceptEncoding.MAX_LENGTH - 7)},br;q=0`
    expect(AcceptEncoding.parse(straddle)).toEqual(new Map([['gzip', 1]]))
    expect(AcceptEncoding.negotiate(straddle, ['br', 'gzip'])).toBe('gzip')
    expect(AcceptEncoding.negotiate(`${' '.repeat(AcceptEncoding.MAX_LENGTH - 3)},br;q=0`, ['br'])).toBe('identity')
  })
})

describe('CompressibleType', () => {
  test('byExtension maps compressible extensions only', () => {
    expect(CompressibleType.byExtension('.js')).toBe('text/javascript')
    expect(CompressibleType.byExtension('CSS')).toBe('text/css')
    expect(CompressibleType.byExtension('.png')).toBeUndefined()
    expect(CompressibleType.byExtension('constructor')).toBeUndefined()
    for (const ext of Object.keys(CompressibleType.EXTENSIONS)) {
      expect(CompressibleType.test(CompressibleType.byExtension(ext))).toBe(true)
    }
  })

  test.each([
    ['application/json', true],
    ['text/html; charset=utf-8', true],
    ['image/svg+xml', true],
    ['application/vnd.api+json', true],
    ['application/javascript', true],
    ['font/ttf', true],
    ['image/png', false],
    ['video/mp4', false],
    ['application/zip', false],
    ['application/octet-stream', false],
    ['text/event-stream', false],
    ['text/css', true],
    ['application/xml', true],
    ['application/wasm', true],
    ['font/otf', true],
    ['APPLICATION/JSON', true],
    ['application/x-ndjson', true],
    ['application/x-www-form-urlencoded', true],
    ['application/graphql', true],
    ['application/csv', true],
    ['application/gzip', false],
    ['audio/mpeg', false],
    ['application/textile-archive', false],
    ['application/text-archive', false],
    ['application/jsonx', false],
    ['', false],
    [undefined, false]
  ] as const)('%p → %p', (type, expected) => {
    expect(CompressibleType.test(type)).toBe(expected)
  })
})

describe('compressionPlugin', () => {
  test.each([
    [{ threshold: -1 }, /threshold/],
    [{ threshold: Number.NaN }, /threshold/],
    [{ threshold: Infinity }, /threshold/],
    [{ encodings: ['gz'] }, /unknown encoding "gz"/],
    [{ encodings: 'gzip' }, /must be an array/],
    [{ brotli: { quality: 12 } }, /brotli.quality/],
    [{ gzip: { level: 10 } }, /gzip.level/],
    [{ deflate: { level: -2 } }, /deflate.level/],
    [{ gzip: { level: 1.5 } }, /gzip.level/],
    [{ zstd: { level: 100 } }, /zstd.level/]
  ])('rejects invalid options %p', (options, message) => {
    expect(() => new Compressor(options as CompressionOptions)).toThrow(message)
    expect(() => new Compressor(options as CompressionOptions)).toThrow(TypeError)
  })

  test('route options are validated at definition time', () => {
    expect(() => new Method({ path: '/x' }).compression({ gzip: { level: 42 } })).toThrow(TypeError)
    expect(() => new Method({ path: '/x' }).compression({ gzip: { level: -1 }, threshold: 0, encodings: ['zstd'] })).not.toThrow()
  })

  test('warns once at startup when zstd is requested but unsupported', async () => {
    const supports = spyOn(Compressor, 'supports').mockImplementation((enc) => enc !== 'zstd')
    try {
      await listen(makeApp({ encodings: ['zstd', 'gzip'] }))
      expect(warn.mock.calls.filter(([message]) => message.includes('zstd'))).toHaveLength(1)
    } finally {
      supports.mockRestore()
    }
    warn.mockClear()
    await listen(makeApp({ encodings: ['zstd'] }))
    await listen(makeApp())
    expect(warn.mock.calls.filter(([message]) => message.includes('zstd'))).toHaveLength(Compressor.supports('zstd') ? 0 : 1)
  })

  test.each([
    [{ filter: 'x' }, /filter must be a function/],
    [{ compressStreams: 'yes' }, /compressStreams must be a boolean/],
    [{ weakenEtag: 1 }, /weakenEtag must be a boolean/]
  ])('rejects invalid option types %p', (options, message) => {
    expect(() => new Compressor(options as unknown as CompressionOptions)).toThrow(message)
  })

  test('warns once per route when route-level zstd is unsupported', async () => {
    const supports = spyOn(Compressor, 'supports').mockImplementation((enc) => enc !== 'zstd')
    try {
      const app = await listen(makeApp())
      warn.mockClear()
      expect((await call(app, '/route-zstd', accept('zstd, gzip'))).headers.get('content-encoding')).toBe('gzip')
      await call(app, '/route-zstd', accept('zstd, gzip'))
      expect(warn.mock.calls.filter(([message]) => message.includes('zstd'))).toHaveLength(1)
    } finally {
      supports.mockRestore()
    }
  })

  test('exports', () => {
    expect(defaultExport).toBe(compressionPlugin)
    expect(new Compressor().options).toEqual(Compressor.DEFAULTS)
    expect(new Compressor({ threshold: undefined, gzip: { level: 1 } }).options.threshold).toBe(1024)
  })

  for (const encoding of ['br', 'gzip', 'deflate', 'zstd'] as const) {
    test.skipIf(!Compressor.supports(encoding))(`compresses JSON with ${encoding}`, async () => {
      const app = await listen(makeApp({ encodings: [encoding] }))
      const res = await call(app, '/big', accept(encoding))
      expect(res.headers.get('content-encoding')).toBe(encoding)
      expect(res.headers.get('vary')).toBe('Accept-Encoding')
      expect(res.headers.get('content-type')).toBe('application/json')
      expect(res.headers.get('content-length')).toBe(String(res.bytes.byteLength))
      expect(res.bytes.byteLength).toBeLessThan(BIG_JSON.length)
      expect(JSON.parse(decode(encoding, res.bytes))).toEqual(BIG)
    })
  }

  test('zstd is skipped when the runtime lacks it', async () => {
    const supports = spyOn(Compressor, 'supports').mockImplementation((enc) => enc !== 'zstd')
    try {
      const app = await listen(makeApp({ encodings: ['zstd', 'gzip'] }))
      expect((await call(app, '/big', accept('zstd, gzip'))).headers.get('content-encoding')).toBe('gzip')
    } finally {
      supports.mockRestore()
    }
  })

  test('identity without Accept-Encoding, but Vary is set', async () => {
    const app = await listen(makeApp())
    const res = await call(app, '/big')
    expect(res.headers.get('content-encoding')).toBeNull()
    expect(res.headers.get('vary')).toBe('Accept-Encoding')
    expect(JSON.parse(decode(null, res.bytes))).toEqual(BIG)
    const none = await call(app, '/big', accept('*;q=0'))
    expect(none.headers.get('content-encoding')).toBeNull()
  })

  test('threshold and route overrides', async () => {
    const app = await listen(makeApp())
    const small = await call(app, '/small', accept('gzip'))
    expect(small.headers.get('content-encoding')).toBeNull()
    expect(small.headers.get('vary')).toBe('Accept-Encoding')
    const route = await call(app, '/route', accept('br, gzip'))
    expect(route.headers.get('content-encoding')).toBe('gzip')
    expect(JSON.parse(decode('gzip', route.bytes))).toEqual({ ok: true })
    expect((await call(app, '/route-empty', accept('gzip'))).headers.get('content-encoding')).toBeNull()
    const off = await call(app, '/off', accept('gzip'))
    expect(off.headers.get('content-encoding')).toBeNull()
    expect(off.headers.get('vary')).toBeNull()
    const zero = await listen(makeApp({ threshold: 0 }))
    expect((await call(zero, '/small', accept('gzip'))).headers.get('content-encoding')).toBe('gzip')
  })

  test('text and binary bodies', async () => {
    const app = await listen(makeApp())
    const text = await call(app, '/text', accept('br'))
    expect(text.headers.get('content-encoding')).toBe('br')
    expect(decode('br', text.bytes)).toBe(TEXT)
    const bin = await call(app, '/bin', accept('gzip'))
    expect(JSON.parse(decode('gzip', bin.bytes))).toEqual(BIG)
  })

  test('304 revalidado mantém Content-Type sem extensão no path: elegível pelo header', async () => {
    const app = await listen(makeApp())
    const res = await call(app, '/revalidate', { headers: { 'accept-encoding': 'gzip', 'if-none-match': 'W/"rv"' } })
    expect(res.status).toBe(304)
    expect(res.headers.get('vary')).toContain('Accept-Encoding')
    expect(res.headers.get('etag')).toBe('W/"rv"')
    expect(res.headers.get('content-encoding')).toBeNull()
    expect(res.bytes.byteLength).toBe(0)
  })

  test.each([
    ['/png', null],
    ['/sse', null],
    ['/empty', null],
    ['/no-content', null],
    ['/not-modified', null],
    ['/partial', 'Accept-Encoding'],
    ['/range', 'Accept-Encoding'],
    ['/unsatisfiable', 'Accept-Encoding'],
    ['/encoded', null],
    ['/no-transform', null]
  ])('skips %s', async (path, vary) => {
    const app = await listen(makeApp())
    const res = await call(app, path, accept('gzip'))
    // Parciais levam o Vary do 200 (RFC 9110 §15.3.7) sem recodificar o corpo.
    expect(res.headers.get('vary')).toBe(vary)
    if (vary) expect(new TextDecoder().decode(res.bytes)).toBe(TEXT)
    if (path !== '/encoded') expect(res.headers.get('content-encoding')).toBeNull()
    else expect(res.headers.get('content-encoding')).toBe('gzip')
  })

  test.each(['gzip', 'br', 'gzip, br'])('pre-encoded body is byte-identical (Accept-Encoding %s)', async (value) => {
    const app = await listen(makeApp())
    const res = await call(app, '/pre-gzipped', accept(value))
    expect(res.headers.get('content-encoding')).toBe('gzip')
    expect(res.bytes).toEqual(PRE_GZIPPED)
    expect(res.headers.get('etag')).toBe('"pre"')
    expect(res.headers.get('accept-ranges')).toBe('bytes')
    expect(decode('gzip', res.bytes)).toBe(TEXT)
  })

  test.each(['/vary-no-transform', '/vary-not-modified'])('skipped %s keeps its own Vary', async (path) => {
    const app = await listen(makeApp())
    const res = await call(app, path, accept('gzip'))
    expect(res.headers.get('vary')).toBe('Origin')
    expect(res.headers.get('content-encoding')).toBeNull()
  })

  test('Accept-Ranges becomes none when a coding is applied', async () => {
    const app = await listen(makeApp())
    const res = await call(app, '/ranges', accept('gzip'))
    expect(res.headers.get('content-encoding')).toBe('gzip')
    expect(res.headers.get('accept-ranges')).toBe('none')
    expect(res.headers.get('etag')).toBe('W/"r"')
    const head = await call(app, '/ranges', accept('gzip', 'HEAD'))
    expect(head.headers.get('content-encoding')).toBe('gzip')
    expect(head.headers.get('accept-ranges')).toBe('none')
    expect(head.headers.get('etag')).toBe('W/"r"')
    expect(head.headers.get('content-length')).toBeNull()
  })

  test.each(Compressor.ENCODINGS.filter((enc) => Compressor.supports(enc)))('progressive %s streams are flushed per chunk', async (encoding) => {
    const app = await listen(makeApp({ encodings: [encoding] }))
    const response = await (app.driver as Adapter<Runtime.Bun>).dispatch(makeRequest(app, '/ndjson-forever', accept(encoding)), (r) => r)
    expect(response!.getHeader('content-encoding')).toBe(encoding)
    const reader = response!.toResponse().body!.getReader()
    const { value } = await reader.read()
    await reader.cancel()
    const buf = Buffer.from(value!)
    const z = zlib as unknown as Record<string, (b: Buffer, o: object) => Buffer>
    const flush = { finishFlush: zlib.constants.Z_SYNC_FLUSH }
    const first = encoding === 'br'
      ? zlib.brotliDecompressSync(buf, { finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH })
      : encoding === 'gzip' ? zlib.gunzipSync(buf, flush)
        : encoding === 'deflate' ? zlib.inflateSync(buf, flush)
          : z.zstdDecompressSync!(buf, { finishFlush: 1 })
    expect(first.toString()).toStartWith('{"i":0}\n')
  })

  test('Content-Encoding: identity is replaced', async () => {
    const app = await listen(makeApp())
    const res = await call(app, '/identity', accept('gzip'))
    expect(res.headers.get('content-encoding')).toBe('gzip')
    expect(decode('gzip', res.bytes)).toBe(TEXT)
  })

  test('HEAD sends the same coding headers as GET', async () => {
    const app = await listen(makeApp())
    const res = await call(app, '/head-etag', accept('gzip', 'HEAD'))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-encoding')).toBe('gzip')
    expect(res.headers.get('vary')).toBe('Accept-Encoding')
    expect(res.headers.get('etag')).toBe('W/"abc"')
    expect(res.headers.get('content-length')).toBeNull()
  })

  test('a throwing filter leaves the response uncompressed', async () => {
    const warn = spyOn(Logger.prototype, 'warn').mockImplementation(() => {})
    try {
      const app = await listen(makeApp({ filter: () => { throw new Error('boom') } }))
      const res = await call(app, '/big', accept('gzip'))
      expect(res.status).toBe(200)
      expect(res.headers.get('content-encoding')).toBeNull()
      expect(warn.mock.calls.some(([message]) => String(message).includes('filter threw'))).toBe(true)
    } finally {
      warn.mockRestore()
    }
  })

  test('custom filter', async () => {
    const app = await listen(makeApp({ filter: (type) => type === 'image/png' }))
    expect((await call(app, '/png', accept('gzip'))).headers.get('content-encoding')).toBe('gzip')
    expect((await call(app, '/big', accept('gzip'))).headers.get('content-encoding')).toBeNull()
  })

  test('ETag, Vary and cookies', async () => {
    const app = await listen(makeApp())
    expect((await call(app, '/etag', accept('gzip'))).headers.get('etag')).toBe('W/"abc"')
    expect((await call(app, '/weak', accept('gzip'))).headers.get('etag')).toBe('W/"abc"')
    expect((await call(app, '/vary', accept('gzip'))).headers.get('vary')).toBe('Origin, Accept-Encoding')
    expect((await call(app, '/vary-dup', accept('gzip'))).headers.get('vary')).toBe('accept-encoding')
    const star = await call(app, '/vary-star', accept('gzip'))
    expect(star.headers.get('vary')).toBe('*')
    expect(star.headers.get('content-encoding')).toBe('gzip')
    const cookies = await call(app, '/cookies', accept('gzip'))
    expect(cookies.headers.getSetCookie()).toEqual(['a=1', 'b=2'])
    expect(cookies.headers.get('x-custom')).toBe('y')
    const keep = await listen(makeApp({ weakenEtag: false }))
    expect((await call(keep, '/etag', accept('gzip'))).headers.get('etag')).toBe('"abc"')
  })

  test('level options change the output', async () => {
    const fast = await call(await listen(makeApp({ brotli: { quality: 0 }, gzip: { level: 1 } })), '/big', accept('br'))
    const best = await call(await listen(makeApp({ brotli: { quality: 11 } })), '/big', accept('br'))
    expect(best.bytes.byteLength).toBeLessThan(fast.bytes.byteLength)
    const g9 = await call(await listen(makeApp({ gzip: { level: 9 }, encodings: ['gzip'] })), '/big', accept('gzip'))
    expect(JSON.parse(decode('gzip', g9.bytes))).toEqual(BIG)
  })

  for (const encoding of ['gzip', 'deflate'] as const) {
    test(`${encoding} level 0 vs 9 changes the size and is passed to zlib`, async () => {
      const spy = spyOn(zlib, encoding)
      try {
        const size = async (level: number) => {
          const app = await listen(makeApp({ encodings: [encoding], [encoding]: { level } }))
          const res = await call(app, '/big', accept(encoding))
          expect(JSON.parse(decode(encoding, res.bytes))).toEqual(BIG)
          return res.bytes.byteLength
        }
        expect(await size(9)).toBeLessThan(await size(0))
        expect(spy.mock.calls.map((c) => (c[1] as zlib.ZlibOptions).level)).toEqual([9, 0])
      } finally {
        spy.mockRestore()
      }
    })
  }

  test.skipIf(!Compressor.supports('zstd'))('zstd level is passed to zlib', async () => {
    const spy = spyOn(zlib, 'zstdCompress')
    try {
      const size = async (level: number) => {
        const res = await call(await listen(makeApp({ encodings: ['zstd'], zstd: { level } })), '/big', accept('zstd'))
        expect(JSON.parse(decode('zstd', res.bytes))).toEqual(BIG)
        return res.bytes.byteLength
      }
      await size(19)
      await size(1)
      expect(spy.mock.calls.map((c) => (c[1] as zlib.ZstdOptions).params?.[zlib.constants.ZSTD_c_compressionLevel])).toEqual([19, 1])
    } finally {
      spy.mockRestore()
    }
  })

  test('brotli picks TEXT mode case-insensitively for text-like types', async () => {
    const spy = spyOn(zlib, 'brotliCompress')
    try {
      const modeFor = async (type: string) => {
        const response = new AsterResponse().setHeader('Content-Type', type).send(TEXT)
        await new Compressor({ filter: () => true }).apply(makeRequest(new AsterFlow({ driver }), '/', accept('br')), response)
        return (spy.mock.calls.at(-1)![1] as zlib.BrotliOptions).params![zlib.constants.BROTLI_PARAM_MODE]
      }
      expect(await modeFor('TEXT/HTML; charset=utf-8')).toBe(zlib.constants.BROTLI_MODE_TEXT)
      expect(await modeFor('application/json')).toBe(zlib.constants.BROTLI_MODE_TEXT)
      expect(await modeFor('application/ld+json')).toBe(zlib.constants.BROTLI_MODE_TEXT)
      expect(await modeFor('application/octet-stream')).toBe(zlib.constants.BROTLI_MODE_GENERIC)
    } finally {
      spy.mockRestore()
    }
  })

  test('route options are merged once per route', async () => {
    const app = await listen(makeApp())
    for (let i = 0; i < 2; i++) {
      expect((await call(app, '/route', accept('br, gzip'))).headers.get('content-encoding')).toBe('gzip')
    }
  })

  test('404, 500 and onRequest short-circuits are compressed', async () => {
    const shortCircuit = Plugin.create({ name: 'short' }).on('onRequest', ({ request, response }) => {
      if (request.getPathname() === '/short') return response.status(403).send({ msg: 'x'.repeat(2000) })
    })
    const app = await listen(makeApp({ threshold: 10 }, (a) => a.use(shortCircuit)))
    const missing = await call(app, '/missing', accept('gzip'))
    expect(missing.status).toBe(404)
    expect(missing.headers.get('content-encoding')).toBe('gzip')
    const boom = await call(app, '/boom', accept('gzip'))
    expect(boom.status).toBe(500)
    expect(boom.headers.get('content-encoding')).toBe('gzip')
    const short = await call(app, '/short', accept('gzip'))
    expect(short.status).toBe(403)
    expect(JSON.parse(decode('gzip', short.bytes)).msg).toHaveLength(2000)
    const invalid = await call(app, '/validated', accept('gzip'))
    expect(invalid.status).toBe(422)
    expect(invalid.headers.get('content-encoding')).toBe('gzip')
    expect(JSON.parse(decode('gzip', invalid.bytes))).toBeObject()
  })

  test('a stream with a known length above the threshold drops Content-Length', async () => {
    const app = await listen(makeApp())
    const res = await call(app, '/gen-big-len', accept('gzip'))
    expect(res.headers.get('content-encoding')).toBe('gzip')
    expect(res.headers.get('content-length')).toBeNull()
    expect(decode('gzip', res.bytes)).toBe(TEXT)
  })

  test('a failing stream source destroys the transform and is logged', async () => {
    const app = await listen(makeApp())
    const response = await (app.driver as Adapter<Runtime.Bun>).dispatch(makeRequest(app, '/gen-fail', accept('gzip')), (r) => r)
    expect(response!.getHeader('content-encoding')).toBe('gzip')
    const collected: Uint8Array[] = []
    const read = (async () => {
      for await (const chunk of response!.toResponse().body!) collected.push(chunk)
    })()
    await expect(read).rejects.toThrow()
    expect(() => zlib.gunzipSync(Buffer.concat(collected))).toThrow()
    expect(warn.mock.calls.some(([message]) => message.includes('stream failed'))).toBe(true)
  })

  test('client aborts are not logged', async () => {
    const app = await listen(makeApp())
    const response = await (app.driver as Adapter<Runtime.Bun>).dispatch(makeRequest(app, '/gen', accept('gzip')), (r) => r)
    const transform = response!.getOutgoing().body as Readable
    transform.destroy()
    await new Promise((resolve) => setImmediate(resolve))
    expect(warn).not.toHaveBeenCalled()
  })

  test('malformed Content-Length on a stream means unknown size', async () => {
    const request = makeRequest(new AsterFlow({ driver }), '/', accept('gzip'))
    for (const [length, expected] of [['abc', 'gzip'], ['1,2', 'gzip'], ['', 'gzip'], ['5', undefined]] as const) {
      const response = new AsterResponse().stream(chunks(), { contentType: 'text/plain' }).setHeader('Content-Length', length)
      await new Compressor().apply(request, response)
      expect(response.getHeader('content-encoding')).toBe(expected)
    }
  })

  test.each(['/gen', '/web', '/node', '/blob'])('streams %s', async (path) => {
    const app = await listen(makeApp())
    const res = await call(app, path, accept('gzip'))
    expect(res.headers.get('content-encoding')).toBe('gzip')
    expect(res.headers.get('content-length')).toBeNull()
    expect(res.headers.get('content-type')).toStartWith('text/plain')
    expect(decode('gzip', res.bytes)).toBe(TEXT)
  })

  test('br stream and stream thresholds', async () => {
    const app = await listen(makeApp())
    const br = await call(app, '/blob', accept('br'))
    expect(decode('br', br.bytes)).toBe(TEXT)
    expect((await call(app, '/blob-small', accept('gzip'))).headers.get('content-encoding')).toBeNull()
    expect((await call(app, '/gen-len', accept('gzip'))).headers.get('content-encoding')).toBeNull()
    expect((await call(app, '/gen', accept('deflate'))).headers.get('content-encoding')).toBe('deflate')
  })

  test.skipIf(!Compressor.supports('zstd'))('zstd stream', async () => {
    const app = await listen(makeApp({ encodings: ['zstd'] }))
    const res = await call(app, '/gen', accept('zstd'))
    expect(decode('zstd', res.bytes)).toBe(TEXT)
  })

  test('compressStreams: false leaves streams alone', async () => {
    const app = await listen(makeApp({ compressStreams: false }))
    const res = await call(app, '/gen', accept('gzip'))
    expect(res.headers.get('content-encoding')).toBeNull()
    expect(decode(null, res.bytes)).toBe(TEXT)
  })

  test('zlib failure falls back to identity', async () => {
    const gzip = spyOn(zlib, 'gzip').mockImplementation(((_input: unknown, _opts: unknown, cb: (err: Error) => void) => cb(new Error('zlib down'))) as never)
    try {
      const app = await listen(makeApp())
      const res = await call(app, '/big', accept('gzip'))
      expect(res.headers.get('content-encoding')).toBeNull()
      expect(JSON.parse(decode(null, res.bytes))).toEqual(BIG)
      expect(warn).toHaveBeenCalled()
    } finally {
      gzip.mockRestore()
    }
  })

  test('streams through the Node ServerResponse path', async () => {
    const app = await listen(makeApp())
    const sink = new PassThrough() as PassThrough & { writeHead: (s: number, h: Record<string, string>) => void, head?: Record<string, string> }
    sink.writeHead = (_status, headers) => { sink.head = headers }
    const collected: Buffer[] = []
    sink.on('data', (c: Buffer) => collected.push(c))
    const done = new Promise((resolve) => sink.on('finish', resolve))
    await (app.driver as Adapter<Runtime.Bun>).dispatch(makeRequest(app, '/gen', accept('gzip')), (r) => r.toServerResponse(sink as unknown as ServerResponse))
    await done
    expect(decode('gzip', Buffer.concat(collected))).toBe(TEXT)
  })

  test('Compressor.apply works without a router or logger', async () => {
    const response = new AsterResponse().setHeader('Content-Type', 'text/plain').send(TEXT)
    const request = makeRequest(new AsterFlow({ driver }), '/', accept('gzip'))
    await new Compressor().apply(request, response)
    expect(response.getHeader('content-encoding')).toBe('gzip')
    const broken = new AsterResponse().setHeader('Content-Type', 'text/plain').send(TEXT)
    const gzip = spyOn(zlib, 'gzip').mockImplementation(((_i: unknown, _o: unknown, cb: (err: Error) => void) => cb(new Error('down'))) as never)
    try {
      await new Compressor().apply(request, broken)
      expect(broken.getHeader('content-encoding')).toBeUndefined()
    } finally {
      gzip.mockRestore()
    }
  })
})

describe.each(['compression-first', 'mutator-first'] as const)('onSend order independence (%s)', (order) => {
  // Plugin que reescreve o corpo e define um ETag forte no onSend (sem opções de ordem).
  const mutator = Plugin.create({ name: 'body-mutator' })
    .on('onSend', ({ response }) => {
      response.replaceBody(TEXT, { contentType: 'text/plain', length: TEXT.length })
      response.removeHeader('ETag').setHeader('ETag', '"x"')
    })

  test('compression runs after a body-mutating onSend regardless of app.use() order', async () => {
    const app: AnyAsterflow = new AsterFlow({ driver })
    if (order === 'compression-first') app.use(compressionPlugin).use(mutator)
    else app.use(mutator).use(compressionPlugin)
    app.controller(new Method({ path: '/mutated' }).handler(({ response }) => response.send('short')))
    await listen(app)
    const { status, headers, bytes } = await call(app, '/mutated', accept('gzip'))
    expect(status).toBe(200)
    expect(headers.get('content-encoding')).toBe('gzip')
    expect(headers.get('etag')).toBe('W/"x"')
    expect(headers.get('content-length')).toBe(String(bytes.byteLength))
    expect(decode('gzip', Buffer.from(bytes))).toBe(TEXT)
  })
})
