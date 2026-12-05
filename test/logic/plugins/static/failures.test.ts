import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readdirSync, readlinkSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { AsterFlow, Logger } from '../../../../core/src/index'
import { Plugin, type AnyPlugin } from '../../../../packages/plugin/src/index'
import { AsterResponse } from '../../../../packages/response/src/index'
import { StaticFile } from '../../../../plugins/static/src/controllers/StaticFile'
import { StaticServer } from '../../../../plugins/static/src/controllers/StaticServer'
import { staticPlugin, type StaticConfig } from '../../../../plugins/static/src/index'
import { tempDir } from '../../../helpers/temp-dir'
import { on, bunServer, nodeServer } from '../../../helpers/runtime'

const root = tempDir('asterflow-static-failures-')
const REQUESTS = 10
let error: ReturnType<typeof spyOn<Logger, 'error'>>

beforeAll(() => {
  error = spyOn(Logger.prototype, 'error').mockImplementation(() => {})
  writeFileSync(path.join(root, 'ok.txt'), 'ok')
  writeFileSync(path.join(root, 'big.bin'), Buffer.alloc(200_000, 1))
  writeFileSync(path.join(root, 'x.constructor'), 'x')
  writeFileSync(path.join(root, '日本.txt'), Buffer.alloc(200_000, 1))
})
afterAll(() => { error.mockRestore() })

/** Descriptors of this process that still point inside `root`, once pending closes had time to run. */
async function openFiles(): Promise<number> {
  const count = () => readdirSync('/proc/self/fd').filter((fd) => {
    try {
      return readlinkSync(`/proc/self/fd/${fd}`).startsWith(root)
    } catch {
      return false
    }
  }).length
  for (let attempt = 0; attempt < 50 && count() > 0; attempt++) await Bun.sleep(10)
  return count()
}

const extra = (hook?: AnyPlugin) => hook ?? Plugin.create({ name: 'none' })
const servers = {
  async node(config: Partial<StaticConfig>, hook?: AnyPlugin) {
    const app = on(new AsterFlow(), 'node').use(staticPlugin, { root, ...config })
    app.use(extra(hook))
    await app.listen({ port: 0, hostname: '127.0.0.1' })
    return { url: `http://127.0.0.1:${(nodeServer(app).address() as AddressInfo).port}`, close: () => app.close({ force: true }) }
  },
  async bun(config: Partial<StaticConfig>, hook?: AnyPlugin) {
    const app = new AsterFlow().use(staticPlugin, { root, ...config })
    app.use(extra(hook))
    await app.listen({ port: 0, hostname: '127.0.0.1' })
    return { url: `http://127.0.0.1:${bunServer(app).port}`, close: () => app.close({ force: true }) }
  }
}

for (const runtime of ['node', 'bun'] as const) {
  describe.skipIf(!existsSync('/proc/self/fd'))(`descriptors of a response that failed (${runtime} adapter)`, () => {
    let server: Awaited<ReturnType<typeof servers.node>>
    afterEach(() => server.close())
    const statuses = async (pathname: string) => {
      const seen = new Set<number>()
      for (let request = 0; request < REQUESTS; request++) {
        const response = await fetch(server.url + pathname)
        await response.arrayBuffer().catch(() => undefined)
        seen.add(response.status)
      }
      return [...seen]
    }

    test('setHeaders that throws', async () => {
      server = await servers[runtime]({ setHeaders: () => { throw new Error('boom') } })
      expect(await statuses('/big.bin')).toEqual([500])
      expect(await openFiles()).toBe(0)
    })

    test('setHeaders that writes a value the transport refuses', async () => {
      server = await servers[runtime]({ setHeaders: (response, file) => { response.setHeader('Content-Disposition', `attachment; filename="${path.basename(file)}"`) } })
      await statuses(`/${encodeURIComponent('日本.txt')}`)
      expect(await openFiles()).toBe(0)
    })

    test('an onSend hook that throws', async () => {
      server = await servers[runtime]({}, Plugin.create({ name: 'broken' }).on('onSend', () => { throw new Error('boom') }))
      expect(await statuses('/big.bin')).toEqual([500])
      expect(await openFiles()).toBe(0)
    })

    test('an onSend hook that replaces the response', async () => {
      server = await servers[runtime]({}, Plugin.create({ name: 'replacer' }).on('onSend', () => new AsterResponse().success({ replaced: true })))
      expect(await statuses('/big.bin')).toEqual([200])
      expect(await openFiles()).toBe(0)
    })
  })
}

describe('a file replaced after it was looked up', () => {
  const send = async (server: StaticServer, pathname: string, headers: Record<string, string> = {}) => {
    const request = { getPath: () => pathname, getSearch: () => '', getMethod: () => 'GET', getHeaders: () => headers }
    const response = await server.handle(request, new AsterResponse())
    return response && { encoding: response.getHeader('Content-Encoding'), text: await response.toResponse().text() }
  }
  const replace = (name: string, content: string) => {
    writeFileSync(path.join(root, `${name}.next`), content)
    renameSync(path.join(root, `${name}.next`), path.join(root, name))
  }

  test('is served again at once, although the old lookup is still memoized', async () => {
    const server = new StaticServer({ root, cache: { ttl: 60_000, maxFileSize: 10 } })
    replace('live.txt', 'first version')
    expect((await send(server, '/live.txt'))?.text).toBe('first version')
    replace('live.txt', 'second version')
    expect((await send(server, '/live.txt'))?.text).toBe('second version')
  })

  test('works for an index, the SPA fallback and a precompressed variant', async () => {
    mkdirSync(path.join(root, 'docs'), { recursive: true })
    const server = new StaticServer({ root, cache: { ttl: 60_000, maxFileSize: 0 }, spa: 'spa.html', precompressed: true })
    for (const version of ['one', 'two']) {
      replace('docs/index.html', `index ${version}`)
      replace('spa.html', `spa ${version}`)
      expect((await send(server, '/docs/'))?.text).toBe(`index ${version}`)
      expect((await send(server, '/some/page', { accept: 'text/html' }))?.text).toBe(`spa ${version}`)
    }
    replace('v.txt', 'plain')
    replace('v.txt.gz', 'compressed 1')
    expect(await send(server, '/v.txt', { 'accept-encoding': 'gzip' })).toEqual({ encoding: 'gzip', text: 'compressed 1' })
    replace('v.txt.gz', 'compressed 2')
    expect(await send(server, '/v.txt', { 'accept-encoding': 'gzip' })).toEqual({ encoding: undefined, text: 'plain' })
    expect(await send(server, '/v.txt', { 'accept-encoding': 'gzip' })).toEqual({ encoding: 'gzip', text: 'compressed 2' })
  })

  test('is a miss once it was removed', async () => {
    const server = new StaticServer({ root, cache: { ttl: 60_000, maxFileSize: 0 } })
    replace('gone.txt', 'here')
    expect((await send(server, '/gone.txt'))?.text).toBe('here')
    rmSync(path.join(root, 'gone.txt'))
    expect(await send(server, '/gone.txt')).toBeUndefined()
  })
})

describe('filesystem errors', () => {
  const failure = (code: string) => Object.assign(new Error(code), { code })

  test('only "there is no such file" is a miss', async () => {
    for (const code of ['ENOENT', 'ENOTDIR', 'ELOOP', 'ENAMETOOLONG']) expect(await StaticFile.missing(Promise.reject(failure(code)))).toBeUndefined()
    for (const code of ['EMFILE', 'EIO', 'EACCES']) await expect(StaticFile.missing(Promise.reject(failure(code)))).rejects.toMatchObject({ code })
    expect(await new StaticFile(root).resolve(`/${'n'.repeat(300)}`)).toMatchObject({ type: 'miss' })
    expect(await new StaticFile(root).resolve('/ok.txt/inside')).toMatchObject({ type: 'miss' })
  })

  test.skipIf(process.getuid?.() === 0)('an unreadable file answers 500 and is logged; it works again once fixed', async () => {
    const file = path.join(root, 'private.txt')
    writeFileSync(file, 'private')
    chmodSync(file, 0o000)
    const server = await servers.node({ cache: { ttl: 60_000 } })
    try {
      error.mockClear()
      expect((await fetch(`${server.url}/private.txt`)).status).toBe(500)
      expect(error).toHaveBeenCalled()
      chmodSync(file, 0o600)
      expect(await (await fetch(`${server.url}/private.txt`)).text()).toBe('private')
    } finally {
      await server.close()
    }
  })

  test('a failed lookup is not memoized', async () => {
    const files = new StaticFile(root, {}, { ttl: 60_000, maxEntries: 10, maxBytes: 0, maxFileSize: 0 })
    const stat = spyOn(StaticFile, 'stat').mockRejectedValueOnce(failure('EMFILE'))
    try {
      await expect(files.resolve('/ok.txt')).rejects.toMatchObject({ code: 'EMFILE' })
      expect(await files.resolve('/ok.txt')).toMatchObject({ type: 'file' })
    } finally {
      stat.mockRestore()
    }
  })

  test('a root created after startup is found', async () => {
    const late = path.join(root, 'late')
    const files = new StaticFile(late)
    expect(await files.realRoot()).toBeUndefined()
    mkdirSync(late)
    expect(await files.realRoot()).toBe(late)
  })

  test('a file named after an Object.prototype member is served', async () => {
    const response = await new StaticServer({ root }).handle({ getPath: () => '/x.constructor', getSearch: () => '', getMethod: () => 'GET', getHeaders: () => ({}) }, new AsterResponse())
    expect(response?.getStatus()).toBe(200)
    expect(response?.getHeader('Content-Type')).toBe('application/octet-stream')
    await response?.toResponse().arrayBuffer()
  })
})
