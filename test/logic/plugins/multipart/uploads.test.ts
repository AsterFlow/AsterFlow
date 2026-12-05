import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { connect, type AddressInfo } from 'node:net'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { AsterFlow, Logger } from '../../../../core/src/index'
import { Plugin } from '../../../../packages/plugin/src/index'
import { AsterResponse } from '../../../../packages/response/src/index'
import { Method } from '../../../../packages/router/src/index'
import { multipartPlugin, MultipartParser, parseMultipart, type MultipartConfig, type MultipartFields } from '../../../../plugins/multipart/src/index'
import { tempDir } from '../../../helpers/temp-dir'
import { on, bunServer, nodeServer } from '../../../helpers/runtime'

const BOUNDARY = '----uploads'
const headers = { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` }
const file = (name: string, filename: string, content: string, type = 'application/octet-stream') =>
  `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n${content}\r\n`
const field = (name: string, value: string) => `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
const body = (...parts: string[]) => `${parts.join('')}--${BOUNDARY}--\r\n`
const parse = (config: MultipartConfig, fields: MultipartFields, ...parts: string[]) =>
  parseMultipart({ raw: Readable.from([body(...parts)]), getHeaders: () => headers }, config, {}, fields)

let temp: string
let error: ReturnType<typeof spyOn<Logger, 'error'>>
beforeEach(() => {
  temp = tempDir('asterflow-uploads-')
  error = spyOn(Logger.prototype, 'error').mockImplementation(() => {})
})
afterEach(() => { error.mockRestore() })

/** Temporary files left in the upload directory once pending removals had time to run. */
async function leftovers(): Promise<string[]> {
  for (let attempt = 0; attempt < 50 && readdirSync(temp).length > 0; attempt++) await Bun.sleep(10)
  return readdirSync(temp)
}

const routes = [
  new Method({ path: '/ok' }).type(Method.POST).handler(({ request, response }) => response.success({ stored: readdirSync(temp).length, files: request.files?.length })),
  new Method({ path: '/throw' }).type(Method.POST).handler(() => { throw new Error('boom') }),
  new Method({ path: '/echo' }).type(Method.POST).handler(({ request, response }) => response.stream(Readable.from(request.files![0]!.stream()))),
  new Method({ path: '/raw-echo' }).type(Method.POST).handler(({ request, response }) => response.stream(request.files![0]!.stream() as Readable))
]

const withRoutes = <D extends 'node' | 'bun'>(runtime: D, config: MultipartConfig) => {
  const app = on(new AsterFlow({ maxBodyBytes: 1024 }), runtime)
    .use(multipartPlugin, { fileHandling: { keepInMemory: false, tempDir: temp }, ...config })
    .use(Plugin.create({ name: 'guard' }).on('onRequest', ({ request, response }) => request.getHeaders()['x-deny'] ? response.unauthorized({ denied: true }) : undefined))
  for (const route of routes) app.controller(route)
  return app
}

const servers = {
  async node(config: MultipartConfig) {
    const app = withRoutes('node', config)
    await app.listen({ port: 0, hostname: '127.0.0.1' })
    return { port: (nodeServer(app).address() as AddressInfo).port, close: () => app.close({ force: true }) }
  },
  async bun(config: MultipartConfig) {
    const app = withRoutes('bun', config)
    await app.listen({ port: 0, hostname: '127.0.0.1' })
    return { port: bunServer(app).port!, close: () => app.close({ force: true }) }
  }
}

for (const runtime of ['node', 'bun'] as const) {
  describe(`uploads stored on disk (${runtime} adapter)`, () => {
    let server: Awaited<ReturnType<typeof servers.node>>
    const start = async (config: MultipartConfig = {}) => { server = await servers[runtime](config) }
    const post = (path: string, content: string, extra: Record<string, string> = {}) =>
      fetch(`http://127.0.0.1:${server.port}${path}`, { method: 'POST', headers: { ...headers, ...extra }, body: content })
    afterEach(() => server.close())

    test('every outcome removes the temporary files', async () => {
      await start()
      const upload = body(file('doc', 'a.txt', 'data'))
      const ok = await post('/ok', upload)
      expect(await ok.json()).toEqual({ stored: 1, files: 1 })
      expect(await leftovers()).toEqual([])
      expect((await post('/throw', upload)).status).toBe(500)
      expect(await leftovers()).toEqual([])
      expect((await post('/ok', upload, { 'x-deny': '1' })).status).toBe(401)
      expect(await leftovers()).toEqual([])
    })

    test('an upload to an unknown URL is not parsed', async () => {
      await start()
      const parser = spyOn(MultipartParser.prototype, 'parse')
      try {
        expect((await post('/nope', body(file('doc', 'a.txt', 'data')))).status).toBe(404)
        expect(parser).not.toHaveBeenCalled()
      } finally {
        parser.mockRestore()
      }
      expect(await leftovers()).toEqual([])
    })

    test('a stored file can be streamed back and is still removed', async () => {
      await start()
      const content = 'x'.repeat(300_000)
      for (const path of ['/echo', '/raw-echo']) {
        const response = await post(path, body(file('doc', 'a.txt', content)))
        expect(response.status).toBe(200)
        expect(await response.text()).toBe(content)
        expect(await leftovers()).toEqual([])
      }
    })

    test('a client that disconnects mid-upload leaves nothing behind', async () => {
      await start()
      const socket = connect(server.port, '127.0.0.1')
      await new Promise((resolve) => socket.once('connect', resolve))
      socket.write(`POST /ok HTTP/1.1\r\nHost: x\r\nContent-Type: ${headers['content-type']}\r\nContent-Length: 4000000\r\n\r\n`)
      socket.write(file('doc', 'a.txt', 'y'.repeat(200_000)))
      for (let attempt = 0; attempt < 100 && readdirSync(temp).length === 0; attempt++) await Bun.sleep(10)
      expect(readdirSync(temp)).toHaveLength(1)
      socket.destroy()
      expect(await leftovers()).toEqual([])
    })

    test('limits.bodyBytes answers 413 for declared and chunked bodies, whatever maxBodyBytes is', async () => {
      await start({ limits: { bodyBytes: 100_000 } })
      // Above the app limit (1024 bytes), below the multipart one.
      expect((await post('/ok', body(field('a', 'x'.repeat(50_000))))).status).toBe(200)

      const big = body(field('a', 'x'.repeat(60_000)), field('b', 'x'.repeat(60_000)))
      const declared = await post('/ok', big)
      expect(declared.status).toBe(413)
      expect(await declared.json()).toEqual({
        error: 'PAYLOAD_TOO_LARGE',
        code: 'LIMIT_BODY_SIZE',
        message: 'Multipart body exceeds the limit of 100000 bytes',
        details: { limit: 100_000 }
      })

      const chunks = Array.from({ length: Math.ceil(big.length / 10_000) }, (_, index) => big.slice(index * 10_000, (index + 1) * 10_000))
      const chunked = await fetch(`http://127.0.0.1:${server.port}/ok`, {
        method: 'POST',
        headers,
        body: new ReadableStream<Uint8Array>({
          pull(controller) {
            const chunk = chunks.shift()
            if (chunk === undefined) controller.close()
            else controller.enqueue(new TextEncoder().encode(chunk))
          }
        })
      })
      expect(chunked.status).toBe(413)
      expect(await leftovers()).toEqual([])
    })
  })
}

describe('routes that keep their body', () => {
  test('a route with rawBody receives the stream untouched', async () => {
    const parser = spyOn(MultipartParser.prototype, 'parse')
    const app = new AsterFlow().use(multipartPlugin)
    app.controller(new Method({ path: '/raw' }).type(Method.POST).handler(async ({ request, response }) =>
      response.success({ bytes: (await new Response(request.getBodyStream()).text()).length })))
    app.routes.list()[0]!.definition.extensions.rawBody = true
    await app.listen({ port: 0, hostname: '127.0.0.1' })
    try {
      const upload = body(field('a', 'b'))
      const response = await fetch(`http://127.0.0.1:${bunServer(app).port}/raw`, { method: 'POST', headers, body: upload })
      expect(await response.json()).toEqual({ bytes: upload.length })
      expect(parser).not.toHaveBeenCalled()
    } finally {
      parser.mockRestore()
      await app.close({ force: true })
    }
  })
})

describe('limits', () => {
  test('fields, parts and the body are bounded by default; undefined keeps a default', async () => {
    const { DEFAULT_CONFIG, resolveConfig } = await import('../../../../plugins/multipart/src/index')
    for (const limit of Object.values(DEFAULT_CONFIG.limits)) expect(Number.isFinite(limit)).toBe(true)
    expect(DEFAULT_CONFIG.limits.bodyBytes).toBe(50 * 1024 * 1024)

    const config = resolveConfig({ limits: { files: undefined, fields: 1 }, fileHandling: { keepInMemory: undefined, tempDir: undefined }, validation: { allowedMimeTypes: undefined } }, '/tmp/x')
    expect(config.limits).toEqual({ ...DEFAULT_CONFIG.limits, fields: 1 })
    expect(config.fileHandling).toEqual({ keepInMemory: true, tempDir: '/tmp/x' })
    expect(config.validation.allowedMimeTypes).toEqual([])
  })

  test('each limit reports its own code', async () => {
    const many = (count: number, part: string) => Array.from({ length: count }, () => part)
    await expect(parse({}, {}, ...many(1001, field('a', '1')))).rejects.toMatchObject({ code: 'LIMIT_PARTS', status: 413 })
    await expect(parse({ limits: { fields: 2 } }, {}, ...many(3, field('a', '1')))).rejects.toMatchObject({ code: 'LIMIT_FIELD_COUNT', status: 413 })
    await expect(parse({ limits: { parts: 2 } }, {}, ...many(3, field('a', '1')))).rejects.toMatchObject({ code: 'LIMIT_PARTS' })
    await expect(parse({ limits: { files: 1 } }, {}, ...many(2, file('a', 'a.txt', '1')))).rejects.toMatchObject({ code: 'LIMIT_FILE_COUNT' })
  })
})

describe('names', () => {
  test('file and field names are read as UTF-8, as browsers write them', async () => {
    const form = new FormData()
    form.append('anexo-é', new Blob(['x']), 'ação-日本-🚀.png')
    form.append('nomeção', 'José')
    const request = new Request('http://x', { method: 'POST', body: form })
    const parsed = await parseMultipart({ raw: request, getHeaders: () => Object.fromEntries(request.headers) })
    expect(parsed.fields).toEqual({ nomeção: 'José' })
    expect(parsed.files.map(({ fieldName, filename, extension }) => ({ fieldName, filename, extension }))).toEqual([{ fieldName: 'anexo-é', filename: 'ação-日本-🚀.png', extension: '.png' }])
  })
})

describe('fields of a route', () => {
  test('a file in an undeclared field is refused; text fields and .multipart({}) are not restricted', async () => {
    const shell = file('shell', 'b.html', '<script>', 'text/html')
    await expect(parse({}, { avatar: {} }, file('avatar', 'a.png', '1'), shell)).rejects.toMatchObject({
      code: 'FIELD_NOT_ALLOWED', status: 422, message: 'Field "shell" does not accept files', details: { field: 'shell' }
    })
    expect((await parse({}, { avatar: {} }, field('shell', 'text'))).fields).toEqual({ shell: 'text' })
    expect((await parse({}, {}, shell)).files).toHaveLength(1)
  })
})

describe('log of rejected uploads', () => {
  test('a mistake of the client is a debug line, a failure of the server an error', async () => {
    const debug = spyOn(Logger.prototype, 'debug').mockImplementation(() => {})
    const server = await servers.node({ limits: { files: 0 } })
    const post = () => fetch(`http://127.0.0.1:${server.port}/ok`, { method: 'POST', headers, body: body(file('doc', 'a.txt', 'data')) })
    try {
      expect((await post()).status).toBe(413)
      expect(error).not.toHaveBeenCalled()
      expect(debug).toHaveBeenCalledWith('Multipart request rejected', { Code: 'LIMIT_FILE_COUNT', Reason: 'Files limit exceeded' })
    } finally {
      debug.mockRestore()
      await server.close()
    }
    const blocked = join(temp, 'not-a-directory')
    writeFileSync(blocked, '')
    const broken = await servers.node({ fileHandling: { keepInMemory: false, tempDir: blocked } })
    try {
      expect((await fetch(`http://127.0.0.1:${broken.port}/ok`, { method: 'POST', headers, body: body(file('doc', 'a.txt', 'data')) })).status).toBe(500)
      expect(error).toHaveBeenCalledTimes(1)
    } finally {
      await broken.close()
    }
  })
})

describe('file inputs left empty', () => {
  const empty = file('avatar', '', '')

  test('an optional one does not reject the form', async () => {
    const parsed = await parse({}, { avatar: { mimeTypes: ['image/png'] } }, empty, field('name', 'Ana'))
    expect(parsed.files).toEqual([])
    expect(parsed.fields).toEqual({ name: 'Ana' })
  })

  test('a required one is missing', async () => {
    await expect(parse({}, { avatar: { required: true } }, empty)).rejects.toMatchObject({ code: 'FIELD_REQUIRED', details: { field: 'avatar' } })
  })

  test('they do not count as files, but an empty file with a name does', async () => {
    const parsed = await parse({ limits: { files: 1 } }, {}, empty, empty, file('doc', 'empty.txt', ''), empty)
    expect(parsed.files.map(({ filename, size }) => ({ filename, size }))).toEqual([{ filename: 'empty.txt', size: 0 }])
    expect(parsed.metadata.filesCount).toBe(1)
  })
})

describe('field names', () => {
  test('names of Object.prototype members are ordinary fields', async () => {
    const { fields } = await parse({}, {}, field('constructor', 'a'), field('toString', 'b'), field('toString', 'c'), field('__proto__', 'd'))
    expect(Object.entries(fields)).toEqual([['constructor', 'a'], ['toString', ['b', 'c']], ['__proto__', 'd']])
    expect(Object.getPrototypeOf(fields)).toBe(Object.prototype)
  })
})

describe('storage failures', () => {
  test('a long or unusual extension does not reach the temporary file name', async () => {
    const config = { fileHandling: { keepInMemory: false, tempDir: temp } }
    const parsed = await parse(config, {}, file('a', `a.${'x'.repeat(300)}`, '1'), file('b', 'b.PNG', '1'))
    const [long, png] = parsed.files
    expect(long!.extension).toHaveLength(301)
    expect(long!.tempPath).toMatch(/multipart-[0-9a-f-]{36}$/)
    expect(png!.tempPath).toEndWith('.PNG')
  })

  test('a filesystem error is a 500 without paths, and the original stays in cause', async () => {
    const blocked = join(temp, 'not-a-directory')
    writeFileSync(blocked, '')
    const failure = await parse({ fileHandling: { keepInMemory: false, tempDir: blocked } }, {}, file('a', 'a.txt', '1')).catch((reason: unknown) => reason)
    expect(failure).toMatchObject({ code: 'STORAGE_ERROR', status: 500, message: 'Unable to store the uploaded file', cause: expect.objectContaining({ code: 'EEXIST' }) })
    const { MultipartError } = await import('../../../../plugins/multipart/src/index')
    if (!(failure instanceof MultipartError)) throw new Error('expected a MultipartError')
    expect(JSON.stringify(failure.toResponse(new AsterResponse()).body)).not.toContain(temp)
  })

  test.skipIf(process.getuid?.() === 0)('a failed write is reported the same way', async () => {
    chmodSync(temp, 0o500)
    try {
      await expect(parse({ fileHandling: { keepInMemory: false, tempDir: temp } }, {}, file('a', 'a.txt', '1')))
        .rejects.toMatchObject({ code: 'STORAGE_ERROR', cause: expect.objectContaining({ code: 'EACCES' }) })
    } finally {
      chmodSync(temp, 0o700)
    }
  })
})

describe('saveAll', () => {
  const save = async (parts: string[], keepInMemory: boolean, options?: Parameters<InstanceType<typeof import('../../../../plugins/multipart/src/index').MultipartRequest>['saveAll']>[1]) => {
    const target = join(temp, 'saved')
    const parsed = await parse({ fileHandling: { keepInMemory, tempDir: join(temp, 'tmp') } }, {}, ...parts)
    const { MultipartRequest } = await import('../../../../plugins/multipart/src/index')
    const request = Object.assign(Object.create(MultipartRequest.prototype) as InstanceType<typeof MultipartRequest>, { files: parsed.files })
    return { target, paths: await request.saveAll(target, options) }
  }

  for (const keepInMemory of [true, false]) {
    test(`files with the same name are all kept (${keepInMemory ? 'memory' : 'disk'})`, async () => {
      const { target, paths } = await save([file('a', 'image.jpg', 'one'), file('b', 'image.jpg', 'two')], keepInMemory)
      expect(new Set(paths).size).toBe(2)
      expect(paths.map((path) => readFileSync(path, 'utf8'))).toEqual(['one', 'two'])
      for (const path of paths) expect(path.slice(target.length)).toMatch(/^\/image(-[0-9a-f]{8})?\.jpg$/)
      // A file already in the directory is never overwritten.
      const again = await save([file('a', 'image.jpg', 'three')], keepInMemory)
      expect(readFileSync(again.paths[0]!, 'utf8')).toBe('three')
      expect(readdirSync(target)).toHaveLength(3)
    })
  }

  test('rename picks the names, still inside the directory', async () => {
    const { target, paths } = await save([file('a', 'a.txt', '1'), file('b', 'b.txt', '2'), file('c', 'c.txt', '3')], true, {
      rename: async (upload, index) => ['../../escape.txt', `${upload.fieldName}-${index}.txt`, '..'][index]!
    })
    expect(paths).toEqual([join(target, 'escape.txt'), join(target, 'b-1.txt'), join(target, 'file')])
    expect(existsSync(join(temp, 'escape.txt'))).toBe(false)
  })

  test('a name longer than the file system accepts is shortened, keeping the extension', async () => {
    const long = `${'é'.repeat(300)}.png`
    const { target, paths } = await save([file('a', long, '1'), file('b', long, '2'), file('c', `a.${'b'.repeat(300)}`, '3')], true)
    const names = paths.map((path) => path.slice(target.length + 1))
    for (const name of names) expect(Buffer.byteLength(name)).toBeLessThanOrEqual(255)
    expect(names.slice(0, 2).every((name) => /^é{120,}(-[0-9a-f]{8})?\.png$/.test(name))).toBe(true)
    expect(names[2]).toBe(`a.${'b'.repeat(253)}`)
    expect(paths.map((path) => readFileSync(path, 'utf8'))).toEqual(['1', '2', '3'])
  })

  test('a NUL in an encoded file name is dropped', async () => {
    const part = `--${BOUNDARY}\r\nContent-Disposition: form-data; name="a"; filename*=utf-8''a%00b.txt\r\n\r\n1\r\n`
    const { target, paths } = await save([part], true)
    expect(paths).toEqual([join(target, 'ab.txt')])
  })

  test('other failures reject', async () => {
    writeFileSync(join(temp, 'saved'), '')
    await expect(save([file('a', 'a.txt', '1')], true)).rejects.toThrow()
  })

  test('save() overwrites unless told otherwise', async () => {
    const [upload] = (await parse({}, {}, file('a', 'a.txt', 'new'))).files
    const path = join(temp, 'kept.txt')
    writeFileSync(path, 'old')
    await expect(upload!.save(path, { overwrite: false })).rejects.toMatchObject({ code: 'EEXIST' })
    expect(readFileSync(path, 'utf8')).toBe('old')
    await upload!.save(path)
    expect(readFileSync(path, 'utf8')).toBe('new')
  })
})
