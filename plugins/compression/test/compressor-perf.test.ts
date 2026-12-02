import { describe, expect, spyOn, test } from 'bun:test'
import zlib from 'node:zlib'
import { AsterFlow } from '../../../core/src/index'
import { Adapter, Runtime } from '../../../packages/adapter/src/index'
import { Request } from '../../../packages/request/src/index'
import { AcceptEncoding, AsterResponse } from '../../../packages/response/src/index'
import { Compressor } from '../src/index'

const app = new AsterFlow({ driver: new Adapter({ runtime: Runtime.Bun, listen: () => {} }) })
const TEXT = 'lorem ipsum dolor sit amet '.repeat(200)

/** Request with the given `Accept-Encoding`. */
function makeRequest(acceptEncoding: string): Request<Runtime.Bun> {
  const RequestClass = app.classes.get(Request)
  return new RequestClass<Runtime.Bun>(new globalThis.Request('http://local/'), {
    getBody: async () => undefined,
    getHeaders: () => ({ 'accept-encoding': acceptEncoding }),
    getMethod: () => 'GET',
    getPathname: () => '/'
  })
}

/** Compresses `body` as text/plain and returns the response. */
async function compress(compressor: Compressor, body: string, acceptEncoding = 'gzip'): Promise<AsterResponse> {
  const response = new AsterResponse().setHeader('Content-Type', 'text/plain').send(body)
  await compressor.apply(makeRequest(acceptEncoding), response)
  return response
}

describe('compression performance paths', () => {
  test('bodies below syncThreshold use the Sync variant, larger ones the threadpool', async () => {
    const sync = spyOn(zlib, 'gzipSync')
    const async = spyOn(zlib, 'gzip')
    try {
      const compressor = new Compressor({ encodings: ['gzip'], syncThreshold: TEXT.length + 1 })
      expect((await compress(compressor, TEXT)).getHeader('content-encoding')).toBe('gzip')
      expect([sync.mock.calls.length, async.mock.calls.length]).toEqual([1, 0])
      const big = TEXT.repeat(2)
      const response = await compress(compressor, big)
      expect(zlib.gunzipSync(response.getOutgoing().body as Uint8Array).toString()).toBe(big)
      expect([sync.mock.calls.length, async.mock.calls.length]).toEqual([1, 1])
      await compress(new Compressor({ encodings: ['gzip'], syncThreshold: 0 }), TEXT)
      expect(async.mock.calls.length).toBe(2)
    } finally {
      sync.mockRestore()
      async.mockRestore()
    }
  })

  test('a throwing Sync compressor falls back to identity', async () => {
    const sync = spyOn(zlib, 'brotliCompressSync').mockImplementation(() => { throw new Error('down') })
    try {
      const response = await compress(new Compressor(), TEXT, 'br')
      expect(response.getHeader('content-encoding')).toBeUndefined()
      expect(response.getOutgoing().body).toBe(TEXT)
    } finally {
      sync.mockRestore()
    }
  })

  test('syncThreshold is validated and defaults to 16 KiB', () => {
    expect(Compressor.DEFAULTS.syncThreshold).toBe(16384)
    expect(() => new Compressor({ syncThreshold: -1 })).toThrow('syncThreshold must be a finite number >= 0')
    expect(() => new Compressor({ syncThreshold: Number.NaN })).toThrow(TypeError)
  })

  test('the threshold is checked before negotiating', async () => {
    const negotiate = spyOn(AcceptEncoding, 'negotiate')
    try {
      const response = await compress(new Compressor(), 'tiny')
      expect(response.getHeader('vary')).toBe('Accept-Encoding')
      expect(negotiate).not.toHaveBeenCalled()
    } finally {
      negotiate.mockRestore()
    }
  })

  test('zlib params are built once and the brotli size hint stays per body', async () => {
    const sync = spyOn(zlib, 'brotliCompressSync')
    try {
      const compressor = new Compressor()
      await compress(compressor, TEXT, 'br')
      await compress(compressor, TEXT.repeat(2), 'br')
      const [first, second] = sync.mock.calls.map((call) => (call[1] as zlib.BrotliOptions).params!)
      expect(first![zlib.constants.BROTLI_PARAM_SIZE_HINT]).toBe(TEXT.length)
      expect(second![zlib.constants.BROTLI_PARAM_SIZE_HINT]).toBe(TEXT.length * 2)
      expect(first![zlib.constants.BROTLI_PARAM_MODE]).toBe(zlib.constants.BROTLI_MODE_TEXT)
    } finally {
      sync.mockRestore()
    }
  })
})
