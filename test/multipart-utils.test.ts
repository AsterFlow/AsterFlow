import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { Method } from '../packages/router/src/index'
import { AsterResponse } from '../packages/response/src/controllers/Response'
import { MultipartParser, parseMultipart } from '../plugins/multipart/src/controllers/MultipartParser'
import '../plugins/multipart/src/controllers/multipartExtension'
import {
  ErrorCodes,
  MultipartError,
  resolveConfig,
  type MultipartFields
} from '../plugins/multipart/src/types/multipart'
import { resolveStream } from '../plugins/multipart/src/utils/stream'

const dirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'asterflow-multipart-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function multipartBody(boundary: string, includeFile = true): string {
  const parts = [
    `--${boundary}\r\nContent-Disposition: form-data; name="name"\r\n\r\nAster\r\n`
  ]
  if (includeFile) {
    parts.push(
      `--${boundary}\r\nContent-Disposition: form-data; name="avatar"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\nhello\r\n`
    )
  }
  parts.push(`--${boundary}--\r\n`)
  return parts.join('')
}

describe('config and errors', () => {
  test('resolveConfig fills defaults and overrides', () => {
    const config = resolveConfig({ limits: { files: 2 }, fileHandling: { keepInMemory: false } }, '/tmp')
    expect(config.limits.files).toBe(2)
    expect(config.limits.fileSize).toBe(10 * 1024 * 1024)
    expect(config.fileHandling.keepInMemory).toBe(false)
    expect(config.fileHandling.tempDir).toBe('/tmp')
    expect(config.validation.allowedMimeTypes).toEqual([])
  })

  test('MultipartError carries code and details', () => {
    const error = new MultipartError('bad', ErrorCodes.INVALID_MIME_TYPE, { field: 'a' })
    expect(error.name).toBe('MultipartError')
    expect(error.code).toBe(ErrorCodes.INVALID_MIME_TYPE)
    expect(error.details).toEqual({ field: 'a' })
  })

  test('toResponse maps status and details', () => {
    const response = new MultipartError('bad', ErrorCodes.INVALID_MIME_TYPE, { field: 'a' }).toResponse(new AsterResponse())
    expect(response.getStatus()).toBe(415)
    expect(response.body).toEqual(expect.objectContaining({
      code: 'INVALID_MIME_TYPE',
      details: { field: 'a' }
    }))

    const validation = new MultipartError('bad', ErrorCodes.VALIDATION_FAILED, { reason: 'x' })
    expect(validation.status).toBe(422)
    expect(validation.toResponse(new AsterResponse()).body).toEqual(expect.objectContaining({ details: { reason: 'x' } }))

    const plain = new MultipartError('bad', ErrorCodes.PARSE_ERROR).toResponse(new AsterResponse())
    expect(plain.getStatus()).toBe(400)
    expect(plain.body).toEqual({ error: 'BAD_REQUEST', code: 'PARSE_ERROR', message: 'bad' })

    const tooLarge = new MultipartError('big', ErrorCodes.LIMIT_FILE_SIZE, { files: ['a'] }).toResponse(new AsterResponse())
    expect(tooLarge.getStatus()).toBe(413)
    expect(tooLarge.context.header['Content-Type']).toBe('application/json')
    expect(tooLarge.body).toEqual(expect.objectContaining({ error: 'PAYLOAD_TOO_LARGE', details: { files: ['a'] } }))
  })
})

describe('resolveStream', () => {
  test('resolves Node streams and nested raw streams', () => {
    expect(resolveStream(Readable.from(['x']))).not.toBeNull()
    expect(resolveStream({ raw: Readable.from(['x']) })).not.toBeNull()
  })

  test('resolves Web Request bodies and null bodies', () => {
    expect(resolveStream(new Request('http://x', { method: 'POST', body: 'x' }))).not.toBeNull()
    expect(resolveStream(new Request('http://x', { method: 'POST' }))).toBeNull()
  })

  test('throws for unsupported values', () => {
    expect(() => resolveStream({})).toThrow()
    expect(() => resolveStream(null)).toThrow()
    expect(() => resolveStream({ raw: {} })).toThrow()
  })
})

describe('multipartExtension', () => {
  test('installs the chain method and extends the route', () => {
    expect(typeof Method.prototype.multipart).toBe('function')

    const route = new Method({ path: '/upload' })
    const extended = route.multipart({ avatar: { required: true } })
    expect(extended.extensions.multipart).toEqual({ avatar: { required: true } })
  })
})

describe('MultipartParser', () => {
  test('parses fields and in-memory files', async () => {
    const boundary = '----test'
    const events: string[] = []
    const parser = new MultipartParser({}, {
      onField: () => events.push('field'),
      onFileStart: () => events.push('start'),
      onFileData: () => events.push('data'),
      onFileEnd: () => events.push('end'),
      onProgress: () => events.push('progress')
    })

    const parsed = await parser.parse({
      raw: Readable.from([multipartBody(boundary)]),
      getHeaders: () => ({ 'content-type': `multipart/form-data; boundary=${boundary}` })
    })

    expect(parsed.fields).toEqual({ name: 'Aster' })
    expect(parsed.files).toHaveLength(1)
    expect(parsed.files[0]!.filename).toBe('a.txt')
    expect(await parsed.files[0]!.toBuffer()).toEqual(Buffer.from('hello'))
    expect(events).toContain('field')
    expect(events).toContain('start')
    expect(events).toContain('data')
    expect(events).toContain('end')
    expect(events).toContain('progress')

    const saved = join(await tempDir(), 'saved.txt')
    await parsed.files[0]!.save(saved)
    expect(await readFile(saved, 'utf-8')).toBe('hello')
    const chunks: Buffer[] = []
    for await (const chunk of Readable.from(parsed.files[0]!.stream())) chunks.push(Buffer.from(chunk))
    expect(Buffer.concat(chunks).toString()).toBe('hello')
  })

  test('parses files to disk', async () => {
    const boundary = '----disk'
    const temp = await tempDir()
    const parser = new MultipartParser({ fileHandling: { keepInMemory: false, tempDir: temp } })
    const parsed = await parser.parse({
      raw: Readable.from([multipartBody(boundary)]),
      getHeaders: () => ({ 'content-type': `multipart/form-data; boundary=${boundary}` })
    })

    expect(parsed.files[0]!.tempPath).toBeDefined()
    expect(await parsed.files[0]!.toBuffer()).toEqual(Buffer.from('hello'))

    const copy = join(temp, 'copy.txt')
    await parsed.files[0]!.save(copy)
    expect(await readFile(copy, 'utf-8')).toBe('hello')
  })

  test('returns empty result without a body', async () => {
    const parsed = await parseMultipart({ raw: new Request('http://x', { method: 'POST' }), getHeaders: () => ({}) })
    expect(parsed).toEqual({
      fields: {},
      files: [],
      metadata: { processingTime: expect.any(Number), fieldsCount: 0, totalSize: 0, filesCount: 0 }
    })
  })

  test('rejects unsupported request bodies', async () => {
    await expect(parseMultipart({ raw: {}, getHeaders: () => ({}) })).rejects.toThrow()
  })

  test('validates file mime/extension and limits', async () => {
    const boundary = '----limit'
    const parser = new MultipartParser({
      limits: { fileSize: 1 },
      validation: { allowedMimeTypes: ['image/png'] }
    })

    await expect(parser.parse({
      raw: Readable.from([multipartBody(boundary)]),
      getHeaders: () => ({ 'content-type': `multipart/form-data; boundary=${boundary}` })
    })).rejects.toThrow()
  })

  describe('route field rules (single pass, streaming)', () => {
    const boundary = '----rules'
    const headers = () => ({ 'content-type': `multipart/form-data; boundary=${boundary}` })
    const part = (name: string, filename: string, type: string, content: string) =>
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n${content}\r\n`
    const body = (...parts: string[]) => Readable.from([parts.join('') + `--${boundary}--\r\n`])
    const codeOf = (promise: Promise<unknown>) => promise.then(() => 'ok', (error: { code: string }) => error.code)

    test('accepts files matching the rules', async () => {
      const parser = new MultipartParser({}, {}, { avatar: { required: true, mimeTypes: ['IMAGE/PNG'], extensions: ['.PNG'], maxSize: 10 } })
      const parsed = await parser.parse({ raw: body(part('avatar', 'a.png', 'image/png', 'hi')), getHeaders: headers })
      expect(parsed.files).toHaveLength(1)
    })

    test('rejects required, multiple, mime, extension and size violations', async () => {
      const png = part('avatar', 'a.png', 'image/png', 'hello world')
      const parse = (fields: MultipartFields, ...parts: string[]) =>
        codeOf(new MultipartParser({}, {}, fields).parse({ raw: body(...parts), getHeaders: headers }))

      expect(await parse({ avatar: { required: true } })).toBe(ErrorCodes.FIELD_REQUIRED)
      expect(await parse({ avatar: {} }, png, png)).toBe(ErrorCodes.FIELD_TOO_MANY_FILES)
      expect(await parse({ avatar: { mimeTypes: ['image/jpeg'] } }, png)).toBe(ErrorCodes.INVALID_MIME_TYPE)
      expect(await parse({ avatar: { extensions: ['.jpg'] } }, png)).toBe(ErrorCodes.INVALID_EXTENSION)
      expect(await parse({ avatar: { maxSize: 4 } }, png)).toBe(ErrorCodes.LIMIT_FILE_SIZE)
    })

    test('removes temp files when validation fails', async () => {
      const temp = await tempDir()
      const parser = new MultipartParser({ fileHandling: { keepInMemory: false, tempDir: temp } }, {}, { avatar: {}, doc: { maxSize: 2 } })
      const code = await codeOf(parser.parse({
        raw: body(part('avatar', 'a.png', 'image/png', 'ok'), part('doc', 'd.txt', 'text/plain', 'too big')),
        getHeaders: headers
      }))
      expect(code).toBe(ErrorCodes.LIMIT_FILE_SIZE)
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(await readdir(temp)).toEqual([])
    })
  })
})
