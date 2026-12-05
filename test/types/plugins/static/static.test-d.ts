import { AsterFlow } from 'asterflow'
import type { AsterResponse } from '@asterflow/response'
import type { Stats } from 'node:fs'
import defaultExport, {
  StaticError,
  staticPlugin,
  type StaticCacheOptions,
  type StaticConfig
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
      cache: { ttl: 500 },
      mimeTypes: { foo: 'text/x-foo' }
    })
    expect<StaticConfig['cache']>().type.toBe<boolean | StaticCacheOptions | undefined>()
    new AsterFlow().use(staticPlugin, { root: '.', prefix: '/', index: false, extensions: false, etag: 'strong', spaCacheControl: 'no-store' })
    expect(defaultExport).type.toBe<typeof staticPlugin>()
  })

  test('use() config', () => {
    // `root` is required (`Plugin.requires`): a config without it does not compile.
    expect(new AsterFlow().use).type.not.toBeCallableWith(staticPlugin, {})
    expect(new AsterFlow().use).type.not.toBeCallableWith(staticPlugin)
    expect(new AsterFlow().use).type.not.toBeCallableWith(staticPlugin, { root: 1 })
    expect(new AsterFlow().use).type.toBeCallableWith(staticPlugin, { root: '.' })
    expect(new AsterFlow().use).type.not.toBeCallableWith(staticPlugin, { root: '.', cache: 'nope' })
    expect(new AsterFlow().use).type.not.toBeCallableWith(staticPlugin, { root: '.', cache: { ttl: 'nope' } })
  })

  test('rejects invalid options', () => {
    expect<StaticConfig>().type.not.toBeAssignableFrom({ root: '.', dotfiles: 'x' as const })
    expect<StaticConfig>().type.not.toBeAssignableFrom({ root: '.', precompressed: ['zstd' as const] })
    expect<StaticConfig>().type.not.toBeAssignableFrom({ prefix: '/' })
    expect<StaticConfig>().type.not.toBeAssignableFrom({ root: '.', etag: 'medium' as const })
  })

  test('configuration errors carry a typed code', () => {
    expect(new StaticError('x', 'ROOT_REQUIRED').code).type.toBe<'ROOT_REQUIRED' | 'INVALID_MAX_AGE' | 'INVALID_SPA'>()
  })
})
