import { AsterFlow } from 'asterflow'
import type { OnSendArgs } from '@asterflow/plugin'
import type { AsterResponse } from '@asterflow/response'
import { Method } from '@asterflow/router'
import compression, {
  AcceptEncoding,
  CompressibleType,
  Compressor,
  compressionPlugin,
  type CompressionOptions,
  type Encoding,
  type RouteCompressionOptions
} from '@asterflow/compression'
import { describe, expect, test } from 'tstyche'
import { z } from 'zod'

describe('compression types', () => {
  test('plugin options', () => {
    expect(compression).type.toBe(compressionPlugin)
    expect(new AsterFlow().use(compressionPlugin, { encodings: ['br', 'zstd'], threshold: 0 })).type.toBeAssignableTo<object>()
    expect<CompressionOptions>().type.not.toBeAssignableFrom({ encodings: ['lz4'] })
    expect<CompressionOptions>().type.not.toBeAssignableFrom({ threshold: '1kb' })
    expect<CompressionOptions>().type.toBeAssignableFrom({ brotli: { quality: 11 }, filter: (type: string | undefined) => !!type })
    expect<CompressionOptions>().type.not.toBeAssignableFrom({ gzip: { level: '9' } })
    expect<Parameters<NonNullable<CompressionOptions['filter']>>[0]>().type.toBe<string | undefined>()
    expect<Parameters<NonNullable<CompressionOptions['filter']>>[1]>().type.toBe<AsterResponse>()
  })

  test('Compressor.apply accepts the onSend hook arguments', () => {
    const args = {} as OnSendArgs
    expect(new Compressor().apply(args.request, args.response, args.router, args.logger)).type.toBe<Promise<void>>()
  })

  test('classes', () => {
    expect(AcceptEncoding.negotiate('gzip', ['gzip'])).type.toBe<Encoding | 'identity' | null>()
    expect(AcceptEncoding.parse('gzip')).type.toBe<Map<string, number>>()
    expect(CompressibleType.test('text/html')).type.toBe<boolean>()
    expect(Compressor.supports('zstd')).type.toBe<boolean>()
    expect(Compressor.supports).type.not.toBeCallableWith('lz4')
  })

  test('route extension', () => {
    const base = Method.type(Method.GET)
    expect(base.compression(false)).type.toBe(base)
    expect(base.compression({ threshold: 1 })).type.toBe(base)
    const typed = Method.type(Method.GET).schema(z.object({ name: z.string() }))
    expect(typed.compression(false)).type.toBe(typed)
    typed.compression(false).handler(({ schema, response }) => {
      expect(schema.name).type.toBe<string>()
      return response.success({ name: schema.name })
    })
    expect(Method.type(Method.GET).compression).type.not.toBeCallableWith({ threshold: 'x' })
    expect(Method.type(Method.GET).compression).type.not.toBeCallableWith({ compressStreams: false })
    expect<RouteCompressionOptions>().type.toBeAssignableFrom({ encodings: ['gzip'] as Encoding[] })
  })
})
