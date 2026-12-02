/**
 * Plugin matrix of the HTTP macrobenchmark: the bare app, each official plugin
 * in isolation, the API stack, the web stack (the kitchen sink is served by
 * `apps/kitchen-sink`). Every app exposes the routes of {@link createBenchApp}
 * so the `ping`, `params` and `echo` scenarios apply to all of them.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { AsterFlow, Logger } from '../../core/src/index.ts'
import type { AnyAdapter } from '../../packages/adapter/src/index.ts'
import type { AnyPlugin } from '../../packages/plugin/src/index.ts'
import { Method, type AnyRouter } from '../../packages/router/src/index.ts'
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

/** Logger that writes nothing, so load runs do not pay for console I/O. */
class SilentLogger extends Logger {
  protected override write(): void {}
}

/** Test-only secret (at least 32 bytes) shared by signing plugins. */
const SECRET = 'bench-secret-with-at-least-32-bytes-long'

/** Plugins of one app, each with its config (`undefined` for the defaults). */
export type PluginSet = ReadonlyArray<readonly [AnyPlugin, Record<string, unknown>?]>

/**
 * Directory served by the static plugin (created lazily, once per process, and removed when it exits).
 *
 * @returns Absolute path of a temp dir holding `a.txt`.
 */
const staticRoot = (() => {
  let root: string | undefined
  return (): string => {
    if (!root) {
      const created = mkdtempSync(join(tmpdir(), 'aster-bench-static-'))
      writeFileSync(join(created, 'a.txt'), 'hello')
      process.once('exit', () => rmSync(created, { recursive: true, force: true }))
      root = created
    }
    return root
  }
})()

const cors = [corsPlugin, { origin: 'https://a.test' }] as const
const helmet = [helmetPlugin] as const
const jwt = [jwtPlugin, { secret: SECRET }] as const
const rateLimit = [rateLimitPlugin, { limit: Number.MAX_SAFE_INTEGER }] as const
const cookie = [cookiePlugin, { secrets: SECRET }] as const
const session = [sessionPlugin, { secrets: SECRET }] as const
const csrf = [csrfPlugin, { secrets: SECRET, allowUnboundTokens: true }] as const
const compression = [compressionPlugin] as const

/** Runtime options of the matrix apps. */
export interface MatrixOptions {
  /** Upstream origin of the `http-proxy` app's `/api` route; defaults to an unreachable port (502). */
  proxyTarget?: string
}

/** Secret of the `jwt` and `auth` apps, exported so the runner can sign a valid Bearer token. */
export const MATRIX_JWT_SECRET = SECRET

/**
 * Builds the plugin list of every matrix entry. `static` needs a directory,
 * so the matrix is a function evaluated only when an app is built.
 *
 * @param options - Runtime options (proxy upstream).
 * @returns Map of app id to plugins.
 */
export function pluginMatrix(options: MatrixOptions = {}): Record<string, PluginSet> {
  return {
    bare: [],
    cors: [cors],
    helmet: [helmet],
    cookie: [cookie],
    session: [session],
    csrf: [session, csrf],
    jwt: [jwt],
    auth: [[authPlugin, { strategies: [new BearerStrategy({ jwt: new JWT({ secret: SECRET }) })] }]],
    'rate-limit': [rateLimit],
    compression: [compression],
    multipart: [[multipartPlugin]],
    static: [[staticPlugin, { root: staticRoot(), prefix: '/static' }]],
    fs: [[fsRoutingPlugin, { routes: [] }]],
    openapi: [[openapiPlugin]],
    'http-proxy': [[httpProxyPlugin, { routes: { '/api': options.proxyTarget ?? 'http://127.0.0.1:9' } }]],
    websocket: [[websocketPlugin]],
    'api-stack': [cors, helmet, jwt, rateLimit],
    'web-stack': [cookie, session, csrf, compression, [staticPlugin, { root: staticRoot(), prefix: '/static' }]]
  }
}

/** Ids of the plugin matrix, in report order (`kitchen` is served separately). */
export const MATRIX_IDS = ['bare', 'cors', 'helmet', 'cookie', 'session', 'csrf', 'jwt', 'auth', 'rate-limit', 'compression', 'multipart', 'static', 'fs', 'openapi', 'http-proxy', 'websocket', 'api-stack', 'web-stack'] as const

/** One id of {@link MATRIX_IDS}. */
export type MatrixId = typeof MATRIX_IDS[number]

/** Body accepted by `POST /echo` (same schema as the shared app). */
const echoSchema = z.object({ name: z.string().min(1), age: z.number().int().min(0) })

/** Body of `GET /large`: JSON well above the compression plugin's default 1 KiB threshold. */
const LARGE_BODY = { text: 'aster '.repeat(800) }

/** Registration surface of an app; `controller()` mutates the app in place. */
interface RouteSink {
  controller(route: AnyRouter): unknown
}

/**
 * Adds the routes that make a plugin do its real work (the active path), so
 * the runner can measure more than the `GET /ping` pass-through cost:
 * a JWT-verified route, an auth-guarded route, a multipart upload, a session
 * read/write, a CSRF-protected POST, a compressible body and a WebSocket echo.
 * Plugins whose active path needs no route (`static`, `http-proxy`) are driven
 * through their own prefixes.
 *
 * @param app - Matrix app (routes are registered in place).
 * @param id - Matrix entry, selecting which routes apply.
 */
function addActiveRoutes(app: RouteSink, id: MatrixId): void {
  switch (id) {
  case 'jwt':
    app.controller(new Method({ path: '/jwt/me' }).type(Method.GET).jwt().handler(({ request, response }) => response.success({ sub: request.jwt.sub })))
    break
  case 'auth':
    app.controller(new Method({ path: '/auth/me' }).type(Method.GET).auth<{ id: string }>().handler(({ request, response }) => response.success({ id: request.user.id })))
    break
  case 'multipart':
    app.controller(new Method({ path: '/upload' }).type(Method.POST).multipart({ file: { required: true } }).handler(({ request, response }) => {
      const file = request.getFile('file')
      return response.success({ name: file.filename, size: file.size })
    }))
    break
  case 'session':
    app.controller(new Method({ path: '/session' }).type(Method.POST).handler(async ({ request, response }) => {
      const session = await request.session()
      const visits = Number(session.get('visits') ?? 0) + 1
      session.set('visits', visits)
      return response.success({ visits })
    }))
    break
  case 'csrf':
    app.controller(new Method({ path: '/csrf/token' }).type(Method.GET).handler(async ({ request, response }) => response.success({ token: await request.csrfToken() })))
    app.controller(new Method({ path: '/csrf/protected' }).type(Method.POST).handler(({ response }) => response.success({ ok: true })))
    break
  case 'compression':
    app.controller(new Method({ path: '/large' }).type(Method.GET).handler(({ response }) => response.success(LARGE_BODY)))
    break
  case 'websocket':
    app.controller(new Method({ path: '/ws' }).ws({ message(conn, data) { conn.send(data) } }))
    break
  default:
    break
  }
}

/**
 * Builds a matrix app on a driver with the shared bench routes plus the
 * active-path routes of its plugin (see {@link addActiveRoutes}). The shared
 * `echo` scenario skips the CSRF-guarded apps (`csrf`, `web-stack`), which answer 403 to a token-less `POST /echo`; their guarded POST is measured by the `csrf` scenario.
 *
 * @param driver - Native adapter.
 * @param id - Matrix entry.
 * @param options - Runtime options (proxy upstream).
 * @returns The configured app (not started).
 */
export function createMatrixApp<D extends AnyAdapter>(driver: D, id: MatrixId, options: MatrixOptions = {}) {
  const app = new AsterFlow({ driver, logger: new SilentLogger() })
  for (const [plugin, config] of pluginMatrix(options)[id] ?? []) Reflect.apply(app.use, app, [plugin, config])
  addActiveRoutes(app, id)
  return app
    .controller(new Method({ path: '/ping' }).type(Method.GET).handler(({ response }) => response.success({ pong: true })))
    .controller(new Method({ path: '/users/:id.number' }).type(Method.GET).handler(({ response, url }) => response.success({ id: url.getParams().id })))
    .controller(new Method({ path: '/echo' }).type(Method.POST).schema(echoSchema).handler(({ response, schema }) => response.success(schema)))
}
