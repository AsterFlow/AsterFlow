/**
 * Marginal per-request cost of each official plugin: a full in-process request
 * (`Adapter.dispatch` plus serialization to a Web `Response`, no socket) on an
 * app with only that plugin, compared against the same app without plugins.
 * Also measures `listen()` (mixin upgrade and the `#mergeContexts` path).
 */
import { bench, group } from 'mitata'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AsterFlow, Logger, type AnyAsterflow } from '../../core/src/index.ts'
import { Adapter, Runtime } from '../../packages/adapter/src/index.ts'
import type { AnyPlugin } from '../../packages/plugin/src/index.ts'
import { createBunRequest, Request as AsterRequest } from '../../packages/request/src/index.ts'
import { Method } from '../../packages/router/src/index.ts'
import { authPlugin, BearerStrategy } from '../../plugins/auth/src/index.ts'
import { compressionPlugin } from '../../plugins/compression/src/index.ts'
import { cookiePlugin } from '../../plugins/cookie/src/index.ts'
import { corsPlugin } from '../../plugins/cors/src/index.ts'
import { csrfPlugin } from '../../plugins/csrf/src/index.ts'
import { fsRoutingPlugin } from '../../plugins/fs/src/index.ts'
import { helmetPlugin } from '../../plugins/helmet/src/index.ts'
import { httpProxyPlugin } from '../../plugins/http-proxy/src/index.ts'
import { JWT, jwtPlugin } from '../../plugins/jwt/src/index.ts'
import { multipartPlugin } from '../../plugins/multipart/src/index.ts'
import { openapiPlugin } from '../../plugins/openapi/src/index.ts'
import { rateLimitPlugin } from '../../plugins/rate-limit/src/index.ts'
import { sessionPlugin } from '../../plugins/session/src/index.ts'
import { staticPlugin } from '../../plugins/static/src/index.ts'
import { websocketPlugin } from '../../plugins/websocket/src/index.ts'
import { expectStatus } from '../shared/expect-status.ts'

/** Logger that writes nothing, so warnings do not pollute the timings. */
class SilentLogger extends Logger {
  protected override write(): void {}
}

const SECRET = 'bench-secret-with-at-least-32-bytes-long'
const staticRoot = mkdtempSync(join(tmpdir(), 'aster-bench-static-'))
process.once('exit', () => rmSync(staticRoot, { recursive: true, force: true }))
writeFileSync(join(staticRoot, 'a.txt'), 'hello')

/** One plugin under test and its config (`undefined` for the defaults). */
type Setup = readonly [name: string, plugins: ReadonlyArray<readonly [AnyPlugin, Record<string, unknown>?]>]

const SETUPS: readonly Setup[] = [
  ['baseline', []],
  ['cors', [[corsPlugin, { origin: 'https://a.test' }]]],
  ['helmet', [[helmetPlugin]]],
  ['cookie', [[cookiePlugin, { secrets: SECRET }]]],
  ['session', [[sessionPlugin, { secrets: SECRET }]]],
  ['csrf (+session)', [[sessionPlugin, { secrets: SECRET }], [csrfPlugin, { secrets: SECRET }]]],
  ['jwt', [[jwtPlugin, { secret: SECRET }]]],
  ['auth', [[authPlugin, { strategies: [new BearerStrategy({ jwt: new JWT({ secret: SECRET }) })] }]]],
  ['rate-limit', [[rateLimitPlugin, { limit: Number.MAX_SAFE_INTEGER }]]],
  ['compression', [[compressionPlugin]]],
  ['multipart', [[multipartPlugin]]],
  ['static', [[staticPlugin, { root: staticRoot, prefix: '/static' }]]],
  ['fs', [[fsRoutingPlugin, { routes: [] }]]],
  ['openapi', [[openapiPlugin]]],
  ['http-proxy', [[httpProxyPlugin, { routes: { '/api': 'http://127.0.0.1:9' } }]]],
  ['websocket', [[websocketPlugin]]]
]

/**
 * Builds an app on a socket-less Bun adapter with the given plugins and a `GET /ping` route.
 *
 * @param plugins - Plugins and configs to install.
 * @returns The app (not started).
 */
function createApp(plugins: Setup[1]): AnyAsterflow {
  const app: AnyAsterflow = new AsterFlow({ driver: new Adapter({ runtime: Runtime.Bun, listen: () => {} }), logger: new SilentLogger() })
  for (const [plugin, config] of plugins) app.use(plugin, config)
  app.controller(new Method({ path: '/ping' }).handler(({ response }) => response.success({ pong: true })))
  return app
}

/**
 * Starts an app without opening a socket (runs the mixin upgrade and `#mergeContexts`).
 *
 * @param app - App to start.
 * @returns The started app.
 */
async function start(app: AnyAsterflow): Promise<AnyAsterflow> {
  await Reflect.apply(app.listen, app, [{}])
  return app
}

/** Request headers a browser would send (exercises cookie, cors and compression parsing). */
const HEADERS = { origin: 'https://a.test', 'accept-encoding': 'gzip, br', cookie: 'theme=dark; lang=en', 'user-agent': 'bench', 'x-forwarded-for': '10.0.0.1' }

const started = await Promise.all(SETUPS.map(async ([name, plugins]) => [name, await start(createApp(plugins))] as const))

const pings = started.map(([name, app]) => {
  const driver = app.driver as Adapter<Runtime.Bun>
  const RequestClass = app.classes.get(AsterRequest)
  return [`plugin ${name}`, () => driver.dispatch(createBunRequest(new Request('http://bench/ping', { headers: HEADERS }), RequestClass), (response) => response.toResponse())] as const
})
for (const [name, ping] of pings) await expectStatus(name, ping)

group('plugins: GET /ping in-process', () => {
  for (const [name, ping] of pings) bench(name, ping)
})

const MERGE_PLUGINS: Setup[1] = [[corsPlugin], [helmetPlugin], [cookiePlugin, { secrets: SECRET }], [jwtPlugin, { secret: SECRET }], [compressionPlugin]]

group('asterflow listen', () => {
  bench('listen() 0 plugins (mergeContexts)', () => start(createApp([])))
  bench('listen() 5 plugins (mergeContexts)', () => start(createApp(MERGE_PLUGINS)))
})
