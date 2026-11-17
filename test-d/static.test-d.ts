import { AsterFlow } from 'asterflow'
import type { AsterResponse, StreamBody } from '@asterflow/response'
import type { AnyAsterRequest } from '@asterflow/request'
import type { Stats } from 'node:fs'
import defaultExport, {
  DEFAULT_CONFIG,
  MimeTypes,
  StaticConditional,
  StaticError,
  StaticRange,
  StaticServer,
  staticPlugin,
  type RangeResult,
  type StaticConfig,
  type StaticLookup
} from '@asterflow/static'
import { describe, expect, test } from 'tstyche'

describe('static types', () => {
  test('config accepts the documented fields', () => {
    new AsterFlow().use(staticPlugin, {
      root: './public',
      prefix: '/assets',
      index: ['index.html'],
      extensions: ['html'],
      dotfiles: 'deny',
      followSymlinks: false,
      etag: true,
      lastModified: true,
      maxAge: 3600,
      immutable: true,
      cacheControl: true,
      acceptRanges: true,
      precompressed: ['br', 'gzip'],
      fallthrough: false,
      spa: 'index.html',
      setHeaders: (response, filePath, stat) => {
        expect(response).type.toBe<AsterResponse>()
        expect(filePath).type.toBe<string>()
        expect(stat).type.toBe<Stats>()
      },
      mimeTypes: { foo: 'text/x-foo' }
    })
    expect(DEFAULT_CONFIG).type.toBe<Omit<StaticConfig, 'root'>>()
    new AsterFlow().use(staticPlugin, { root: '.', prefix: '/', index: false, extensions: false, etag: 'strong', spaCacheControl: 'no-store' })
    expect(defaultExport).type.toBe<typeof staticPlugin>()
  })

  test('use() config', () => {
    // `root` é obrigatório via Plugin.requires: ausente = erro de compilação.
    expect(new AsterFlow().use).type.not.toBeCallableWith(staticPlugin, {})
    expect(new AsterFlow().use).type.not.toBeCallableWith(staticPlugin)
    expect(new AsterFlow().use).type.not.toBeCallableWith(staticPlugin, { root: 1 })
    expect(new AsterFlow().use).type.toBeCallableWith(staticPlugin, { root: '.' })
  })

  test('rejects invalid options', () => {
    expect<StaticConfig>().type.not.toBeAssignableFrom({ root: '.', dotfiles: 'x' as const })
    expect<StaticConfig>().type.not.toBeAssignableFrom({ root: '.', precompressed: ['zstd' as const] })
    expect<StaticConfig>().type.not.toBeAssignableFrom({ prefix: '/' })
    expect<StaticConfig>().type.not.toBeAssignableFrom({ root: '.', etag: 'medium' as const })
  })

  test('static helpers', () => {
    const range = StaticRange.parse('bytes=0-1', 10)
    expect(range).type.toBe<RangeResult>()
    if (range.type === 'range') expect(range.start).type.toBe<number>()
    expect(StaticConditional.etag({ size: 1, mtimeMs: 1 })).type.toBe<string>()
    expect(MimeTypes.lookup('png')).type.toBe<string>()
    expect(new StaticError('x', 'ROOT_REQUIRED').code).type.toBe<'ROOT_REQUIRED' | 'INVALID_MAX_AGE'>()
    expect(StaticServer.for({ root: '.' })).type.toBe<StaticServer>()
    expect<StaticLookup['type']>().type.toBe<'file' | 'directory' | 'miss' | 'forbidden' | 'bad'>()
    const server = StaticServer.for({ root: '.' })
    const response = {} as AsterResponse
    const request = { getPath: () => '/', getSearch: () => '', getMethod: () => 'GET', getHeaders: () => ({}) }
    expect(server.handle).type.toBeCallableWith(request, response)
    expect(server.handle).type.not.toBeCallableWith({}, response)
    expect(server.handle).type.toBeCallableWith({} as AnyAsterRequest, response)
    expect(server.handle(request, response)).type.toBe<Promise<AsterResponse | undefined>>()
    class SubResponse extends (Object as unknown as new () => AsterResponse) { readonly sub = true }
    const sub = new SubResponse()
    expect(server.handle(request, sub)).type.toBe<Promise<SubResponse | undefined>>()
    expect<StreamBody>().type.not.toBe<never>()
  })
})
