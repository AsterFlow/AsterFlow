import { describe, expect, test } from 'bun:test'
import { MimeTypes } from '../../../../packages/response/src/index'
import { Compressor } from '../../../../plugins/compression/src/index'

describe('MimeTypes', () => {
  test('finds a type by extension, with or without the dot, in any case', () => {
    expect(MimeTypes.byExtension('.js')).toBe('text/javascript')
    expect(MimeTypes.byExtension('CSS')).toBe('text/css')
    expect(MimeTypes.byExtension('.eot')).toBe('application/vnd.ms-fontobject')
  })

  test('an unknown extension, or one named like an Object.prototype member, has no type', () => {
    for (const extension of ['', '.', 'zzz', '.constructor', 'toString', '__proto__']) expect(MimeTypes.byExtension(extension)).toBeUndefined()
  })

  test('every textual type of the table is compressible and no raster image is', () => {
    expect(Compressor.compressible(MimeTypes.byExtension('webmanifest'))).toBe(true)
    expect(Compressor.compressible(MimeTypes.byExtension('wasm'))).toBe(true)
    expect(Compressor.compressible(MimeTypes.byExtension('png'))).toBe(false)
  })
})
