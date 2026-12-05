import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { AsterFlow, Logger } from '../core/src/index'
import { Adapter, Runtime } from '../packages/adapter/src/index'
import { Method } from '../packages/router/src/index'
import { compressionPlugin } from '../plugins/compression/src/index'
import { corsPlugin } from '../plugins/cors/src/index'
import { helmetPlugin } from '../plugins/helmet/src/index'
import { httpProxyPlugin } from '../plugins/http-proxy/src/index'
import { multipartPlugin } from '../plugins/multipart/src/index'
import { rateLimitPlugin } from '../plugins/rate-limit/src/index'
import { staticPlugin } from '../plugins/static/src/index'
import { websocketPlugin } from '../plugins/websocket/src/index'
import { tempDir } from './helpers/temp-dir'

const root = tempDir('asterflow-option-validation-')
writeFileSync(path.join(root, 'index.html'), '<h1>home</h1>')

/** `app.use()` and the builders without the option types: what plain JS or a JSON config can pass. */
interface LooseApp {
  use(plugin: unknown, config?: unknown): LooseApp
  controller(route: unknown): LooseApp
  listen(options: object): Promise<void>
}
type LooseRoute = Record<'cors' | 'rateLimit' | 'compression' | 'multipart' | 'ws' | 'proxy', (options: unknown) => { handler(fn: unknown): unknown }>

const create = () => new AsterFlow({ driver: new Adapter({ runtime: Runtime.Node, listen: () => {} }) }) as unknown as LooseApp
const route = (pathname = '/x') => new Method({ path: pathname }) as unknown as LooseRoute

/** Message `listen()` fails with, or `undefined` when it accepts the options. */
async function failure(plugin: unknown, config: unknown): Promise<string | undefined> {
  try {
    await create().use(plugin, config).listen({})
    return undefined
  } catch (error) {
    return (error as Error).message
  }
}

describe('unknown option names', () => {
  const cases: Array<[name: string, plugin: unknown, config: object, message: string]> = [
    ['cors', corsPlugin, { origins: ['https://mine.test'] }, 'cors: unknown option "origins". Known options: origin,'],
    ['rate-limit', rateLimitPlugin, { max: 5 }, 'rate-limit: unknown option "max". Did you mean "limit"?'],
    ['compression', compressionPlugin, { minSize: 5 }, 'compression: unknown option "minSize". Did you mean "threshold"?'],
    ['static', staticPlugin, { root, maxage: 5 }, '@asterflow/static: unknown option "maxage". Did you mean "maxAge"?'],
    ['helmet', helmetPlugin, { hsts: false }, 'helmet: unknown option "hsts". Did you mean "strictTransportSecurity"?'],
    ['multipart', multipartPlugin, { fileSize: 10 }, 'multipart: unknown option "fileSize". Did you mean "limits.fileSize"?'],
    ['multipart limits', multipartPlugin, { limits: { size: 10 } }, 'multipart: limits: unknown option "size". Known options:'],
    ['websocket', websocketPlugin, { origin: ['https://a.test'] }, 'websocket: unknown option "origin". Did you mean "origins"?'],
    ['http-proxy', httpProxyPlugin, { target: 'http://u.test' }, 'http-proxy: unknown option "target". Known options: routes, defaults.'],
    ['http-proxy route', httpProxyPlugin, { routes: { '/api': { target: 'http://u.test', changeorigin: true } } }, 'http-proxy: routes["/api"]: unknown option "changeorigin". Did you mean "changeOrigin"?'],
    ['http-proxy defaults', httpProxyPlugin, { defaults: { target: 'http://u.test' } }, 'http-proxy: defaults: unknown option "target".']
  ]
  test.each(cases)('%s refuses them at listen()', async (_name, plugin, config, message) => {
    expect(await failure(plugin, config)).toStartWith(message)
  })

  test('route options refuse them where the route is declared', () => {
    expect(() => route().rateLimit({ limit: 1, windowMs: 1 })).toThrow('rate-limit: .rateLimit(): unknown option "windowMs". Did you mean "window"?')
    expect(() => route().compression({ filter: () => true })).toThrow('compression: .compression(): unknown option "filter". Known options:')
    expect(() => route().multipart({ doc: { type: 'image/png' } })).toThrow('multipart: .multipart() field "doc": unknown option "type".')
    expect(() => route().ws({ onMessage: () => {} })).toThrow('websocket: .ws(): unknown option "onMessage". Did you mean "message"?')
  })
})

describe('option values', () => {
  test('multipart limits must be sizes', async () => {
    const message = (name: string, shown: string) => `multipart: limits.${name} must be an integer >= 0 or Infinity (received ${shown})`
    expect(await failure(multipartPlugin, { limits: { fileSize: Number.NaN } })).toBe(message('fileSize', 'NaN'))
    expect(await failure(multipartPlugin, { limits: { fileSize: -1 } })).toBe(message('fileSize', '-1'))
    expect(await failure(multipartPlugin, { limits: { fileSize: '10mb' } })).toBe(message('fileSize', '"10mb"'))
    expect(await failure(multipartPlugin, { limits: { bodyBytes: '1kb' } })).toBe(message('bodyBytes', '"1kb"'))
    expect(await failure(multipartPlugin, { limits: { files: 1.5 } })).toBe(message('files', '1.5'))
    expect(await failure(multipartPlugin, { limits: { files: 0, fileSize: Infinity, parts: undefined } })).toBeUndefined()
    expect(await failure(multipartPlugin, { limits: 10 })).toBe('multipart: limits must be an object (received 10)')
    expect(await failure(multipartPlugin, { fileHandling: { keepInMemory: 'no' } })).toBe('multipart: fileHandling.keepInMemory must be a boolean (received "no")')
    expect(await failure(multipartPlugin, { validation: { allowedMimeTypes: 'image/png' } })).toBe('multipart: validation.allowedMimeTypes must be an array of strings (received "image/png")')
    expect(() => route().multipart({ doc: { maxSize: '1mb' } })).toThrow('multipart: .multipart() field "doc": maxSize must be an integer >= 0 or Infinity (received "1mb")')
    expect(() => route().multipart({ doc: true })).toThrow('multipart: .multipart() field "doc" must be an object (received true)')
  })

  test('websocket numbers, origins and choices', async () => {
    expect(await failure(websocketPlugin, { maxPayload: Number.NaN })).toBe('websocket: maxPayload must be an integer >= 1 (received NaN)')
    expect(await failure(websocketPlugin, { maxPayload: '1mb' })).toBe('websocket: maxPayload must be an integer >= 1 (received "1mb")')
    expect(await failure(websocketPlugin, { idleTimeout: 961 })).toBe('websocket: idleTimeout must be an integer between 0 and 960 (received 961)')
    expect(await failure(websocketPlugin, { maxQueuedBytes: -1 })).toBe('websocket: maxQueuedBytes must be an integer >= 0 or Infinity (received -1)')
    expect(await failure(websocketPlugin, { backpressure: 'wait' })).toBe('websocket: backpressure must be \'drop\' or \'close\' (received "wait")')
    expect(await failure(websocketPlugin, { trustProxy: 1 })).toBe('websocket: trustProxy must be a boolean (received 1)')
    expect(await failure(websocketPlugin, { protocols: 'v1' })).toBe('websocket: protocols must be an array of strings (received "v1")')
    expect(await failure(websocketPlugin, { origins: '*' })).toBe('websocket: origins must be an array of origins or a function (received "*"). To accept every origin use origins: () => true')
    expect(await failure(websocketPlugin, { origins: ['*'] })).toBe('websocket: origins does not support "*". To accept every origin use origins: () => true')
    for (const origin of ['app.example.com', 'localhost:3000', 'wss://app.example.com', 'https://app.example.com/path', 'https://app.example.com:99999', 7]) {
      expect(await failure(websocketPlugin, { origins: [origin] })).toContain('in origins; expected a serialized origin such as "https://example.com"')
    }
    expect(await failure(websocketPlugin, { origins: ['https://app.example.com', 'http://localhost:3000/', 'null', 'chrome-extension://abc'], maxQueuedBytes: Infinity, protocols: ['v1'] })).toBeUndefined()
    expect(await failure(websocketPlugin, { origins: () => true })).toBeUndefined()
    expect(() => route().ws({ origins: '*' })).toThrow('websocket: .ws(): origins must be an array')
    expect(() => route().ws({ maxPayload: 0 })).toThrow('websocket: .ws(): maxPayload must be an integer >= 1 (received 0)')
    expect(() => route().ws({ message: 'x' })).toThrow('websocket: .ws(): message must be a function (received "x")')
  })

  test('http-proxy prefixes, targets and limits name the route', async () => {
    const target = 'http://u.test'
    const routes = (options: unknown, prefix = '/api') => failure(httpProxyPlugin, { routes: { [prefix]: options } })
    expect(await routes(target, '/api/*')).toStartWith('http-proxy: invalid prefix "/api/*" in routes: a prefix already covers everything below it, use "/api".')
    expect(await routes(target, '/users/:id/x')).toContain('use "/users"')
    expect(await routes(target, '*')).toContain('use "/"')
    expect(await routes('localhost:3000')).toBe('http-proxy: routes["/api"]: Invalid proxy target "localhost:3000": it must be an absolute http:// or https:// URL. Did you mean "http://localhost:3000"?')
    expect(await routes('ftp://u.test')).toBe('http-proxy: routes["/api"]: Invalid proxy target "ftp://u.test": it must be an absolute http:// or https:// URL')
    expect(await routes({})).toBe('http-proxy: routes["/api"]: Invalid proxy target: "target" is missing')
    expect(await routes({ target, timeout: '5s' })).toBe('http-proxy: routes["/api"]: timeout must be a number of milliseconds between 0 (off) and 2147483647 (received "5s")')
    for (const timeout of [Number.NaN, -1, Infinity]) expect(await failure(httpProxyPlugin, { defaults: { timeout } })).toStartWith('http-proxy: defaults: timeout must be')
    expect(await routes({ target, maxBodyBytes: '1mb' })).toBe('http-proxy: routes["/api"]: maxBodyBytes must be an integer >= 0 or Infinity (received "1mb")')
    expect(await routes({ target, transport: 'undici' })).toBe('http-proxy: routes["/api"]: transport must be \'auto\', \'fetch\' or \'node\' (received "undici")')
    expect(await routes({ target, trustForwarded: 'yes' })).toBe('http-proxy: routes["/api"]: trustForwarded must be a boolean (received "yes")')
    expect(await routes({ target, via: true })).toBe('http-proxy: routes["/api"]: via must be a string (received true)')
    expect(await routes({ target, timeout: 0, maxBodyBytes: Infinity, transport: 'node' })).toBeUndefined()

    const app = create().use(httpProxyPlugin).controller(route('/billing').proxy('billing:80').handler(() => {}))
    await expect(app.listen({})).rejects.toThrow('http-proxy: .proxy() of route "/billing": Invalid proxy target "billing:80"')
  })

  test('static refuses a spa that is not a file name', async () => {
    for (const spa of [true, '', 1]) expect(await failure(staticPlugin, { root, spa })).toStartWith('@asterflow/static: `spa` must be a file name')
  })
})

describe('static warnings', () => {
  let warn: ReturnType<typeof spyOn<Logger, 'warn'>>
  beforeEach(() => { warn = spyOn(Logger.prototype, 'warn').mockImplementation(() => {}) })
  afterEach(() => { warn.mockRestore() })

  test('listen() warns about a missing spa file and a root that is not a directory', async () => {
    expect(await failure(staticPlugin, { root, spa: 'index.html' })).toBeUndefined()
    expect(warn).not.toHaveBeenCalled()
    await failure(staticPlugin, { root, spa: 'nope.html' })
    expect(warn).toHaveBeenLastCalledWith('Static `spa` file "nope.html" does not exist in the root; navigations will miss until it does', { Root: root })
    const file = path.join(root, 'index.html')
    await failure(staticPlugin, { root: file })
    expect(warn).toHaveBeenLastCalledWith('Static root is not a directory; every request will miss', { Root: file })
  })
})

describe('a route option of a plugin that is not registered', () => {
  const cases: Array<[name: string, declare: () => unknown]> = [
    ['rate-limit', () => route().rateLimit({ limit: 1, window: 1000 }).handler(() => {})],
    ['multipart', () => route().multipart({ doc: { required: true } }).handler(() => {})],
    ['http-proxy', () => route().proxy('http://u.test').handler(() => {})],
    ['websocket', () => route().ws({}).handler(() => {})]
  ]
  test.each(cases)('%s: listen() fails instead of ignoring it', async (name, declare) => {
    await expect(create().controller(declare()).listen({})).rejects.toThrow(`plugin "${name}", which is not registered`)
  })

  test('several of them are all required, and .rateLimit(false) needs nothing', async () => {
    const both = (route().rateLimit({ limit: 1, window: 1000 }) as unknown as LooseRoute).multipart({ doc: {} }).handler(() => {})
    await expect(create().use(multipartPlugin).controller(both).listen({})).rejects.toThrow('plugin "rate-limit"')
    await expect(create().use(rateLimitPlugin).controller(both).listen({})).rejects.toThrow('plugin "multipart"')
    await create().use(rateLimitPlugin).use(multipartPlugin).controller(both).listen({})
    await create().controller(route().rateLimit(false).handler(() => {})).listen({})
  })
})
