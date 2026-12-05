import { beforeAll, describe, expect, spyOn, test } from 'bun:test'
import type { Stats } from 'node:fs'
import { mkdir, rename, stat, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { AsterFlow } from '../core/src/index'
import { Adapter, Runtime } from '../packages/adapter/src/index'
import { Request } from '../packages/request/src/index'
import { AsterResponse } from '../packages/response/src/index'
import { StaticServer } from '../plugins/static/src/controllers/StaticServer'
import { staticPlugin, type StaticConfig } from '../plugins/static/src/index'
import { DEFAULT_CACHE, bodyCache, resolveCacheOptions, sameVersion } from '../plugins/static/src/controllers/StaticCache'
import { tempDir } from './helpers/temp-dir'

let base: string
let root: string

beforeAll(async () => {
  base = tempDir('aster-static-cache-')
  root = path.join(base, 'public')
  await mkdir(path.join(root, 'dir'), { recursive: true })
  await writeFile(path.join(root, 'a.txt'), '0123456789')
  await writeFile(path.join(root, 'a.txt.gz'), 'GZ')
  await writeFile(path.join(root, 'big.txt'), 'x'.repeat(100))
  await writeFile(path.join(root, 'dir/index.html'), '<h1>dir</h1>')
  await writeFile(path.join(base, 'secret.txt'), 'SECRET')
  await symlink(path.join(base, 'secret.txt'), path.join(root, 'out'))
})


async function ready(config: Partial<StaticConfig>) {
  const app = new AsterFlow({ driver: new Adapter({ runtime: Runtime.Node, listen: () => {} }) }).use(staticPlugin, { root, ...config })
  await Reflect.apply(app.listen, app, [{}])
  return app
}
type App = Awaited<ReturnType<typeof ready>>

async function call(app: App, url: string, headers: Record<string, string> = {}, method = 'GET') {
  const Ctor = app.classes.get(Request)
  const request = new Ctor({} as never, { getBody: () => undefined, getHeaders: () => headers, getMethod: () => method, getTarget: () => url })
  const response = await app.driver.dispatch(request, (r: AsterResponse) => r)
  if (!(response instanceof AsterResponse)) throw new Error(`no response for ${url}`)
  const web = response.toResponse({ method })
  return { status: web.status, text: await web.text(), header: (name: string) => web.headers.get(name) }
}

const fakeStat = (over: Partial<Stats> = {}): Stats => Object.assign(Object.create(null), { ino: 1, dev: 1, size: 3, mtimeMs: 1, ...over })
const entry = (size: number, stat = fakeStat({ size })) => ({ stat, bytes: new Uint8Array(size), blob: new Blob([]) })

describe('cache primitives', () => {
  test('resolveCacheOptions', () => {
    expect(resolveCacheOptions(undefined)).toBeUndefined()
    expect(resolveCacheOptions(false)).toBeUndefined()
    expect(resolveCacheOptions(true)).toEqual(DEFAULT_CACHE)
    expect(resolveCacheOptions({ ttl: 5, maxBytes: -1, maxFileSize: Number.NaN })).toEqual({ ...DEFAULT_CACHE, ttl: 5 })
  })

  test('bodyCache: LRU by bytes, size limits, version check', () => {
    const cache = bodyCache({ ...DEFAULT_CACHE, maxBytes: 10, maxFileSize: 6 })!
    const a = entry(4)
    cache.set('a', a)
    cache.set('b', entry(4))
    expect(cache.get('a')).toBe(a)
    // 'b' is the least recently used now.
    cache.set('c', entry(4))
    expect(cache.get('b')).toBeUndefined()
    expect(cache.calculatedSize).toBe(8)
    cache.set('c', entry(7))
    expect(cache.has('c')).toBe(false)
    expect(bodyCache({ ...DEFAULT_CACHE, maxBytes: 0 })).toBeUndefined()
    expect(sameVersion(fakeStat(), fakeStat({ ino: 2 }))).toBe(false)
  })
})

describe('cached serving', () => {
  test('GET, Range, HEAD and variants are served from memory', async () => {
    const app = await ready({ cache: { ttl: 60_000, maxFileSize: 50 }, precompressed: ['gzip'] })
    const first = await call(app, '/a.txt')
    expect(first.text).toBe('0123456789')
    expect((await call(app, '/a.txt')).text).toBe('0123456789')
    const ranged = await call(app, '/a.txt', { range: 'bytes=2-4' })
    expect([ranged.status, ranged.text, ranged.header('content-length')]).toEqual([206, '234', '3'])
    const head = await call(app, '/a.txt', {}, 'HEAD')
    expect([head.status, head.text, head.header('content-length')]).toEqual([200, '', '10'])
    const gz = await call(app, '/a.txt', { 'accept-encoding': 'gzip' })
    expect([gz.header('content-encoding'), gz.text]).toEqual(['gzip', 'GZ'])
    // Above maxFileSize: streamed from the descriptor.
    expect((await call(app, '/big.txt')).text).toBe('x'.repeat(100))
    expect((await call(app, '/dir/')).text).toBe('<h1>dir</h1>')
    expect((await call(app, '/out')).status).toBe(404)
    expect((await call(app, '/nope.txt')).status).toBe(404)
  })

  test('changes become visible after the ttl; a swapped inode is never served stale past it', async () => {
    const file = path.join(root, 'live.txt')
    await writeFile(file, 'one')
    const app = await ready({ cache: { ttl: 20 } })
    expect((await call(app, '/live.txt')).text).toBe('one')
    await writeFile(`${file}.tmp`, 'two!')
    await rename(`${file}.tmp`, file)
    await Bun.sleep(30)
    expect((await call(app, '/live.txt')).text).toBe('two!')
    // Negative entry expires too.
    expect((await call(app, '/later.txt')).status).toBe(404)
    await writeFile(path.join(root, 'later.txt'), 'here')
    await Bun.sleep(30)
    expect((await call(app, '/later.txt')).text).toBe('here')
  })

  test('ttl 0: no memoized lookups, bodies revalidated by stat each request', async () => {
    const server = new StaticServer({ root, cache: { ttl: 0 } })
    const app = await ready({})
    const handle = async () => {
      const response = await server.handle(new (app.classes.get(Request))({} as never, { getBody: () => undefined, getHeaders: () => ({}), getMethod: () => 'GET', getTarget: () => '/a.txt' }), new (app.classes.get(AsterResponse))())
      return response?.toResponse().text()
    }
    expect(await handle()).toBe('0123456789')
    expect(server.bodies?.calculatedSize).toBe(10)
    expect(await handle()).toBe('0123456789')
  })

  test('file shrinking while read is streamed instead of cached', async () => {
    const server = new StaticServer({ root, cache: true })
    const lookup = await server.files.resolve('/a.txt')
    if (lookup.type !== 'file') throw new Error('expected file')
    const real = await stat(path.join(root, 'a.txt'))
    const grown = Object.assign(Object.create(Object.getPrototypeOf(real)), real, { size: real.size + 5 })
    // A stat claiming more bytes than the file holds: readWhole hits EOF early.
    const fstatLike = spyOn(server as unknown as { readWhole: (fd: number, s: Stats) => Promise<Uint8Array | undefined> }, 'readWhole')
    fstatLike.mockImplementationOnce((fd: number) => StaticServer.prototype['readWhole'].call(server, fd, grown))
    const app = await ready({})
    const response = await server.handle(new (app.classes.get(Request))({} as never, { getBody: () => undefined, getHeaders: () => ({}), getMethod: () => 'GET', getTarget: () => '/a.txt' }), new (app.classes.get(AsterResponse))())
    expect(await response?.toResponse().text()).toBe('0123456789')
    expect(server.bodies?.calculatedSize).toBe(0)
    fstatLike.mockRestore()
  })
})
