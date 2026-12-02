/**
 * Kitchen-sink application: one AsterFlow app that wires every first-party
 * plugin and exercises every core feature (all HTTP methods, typed params,
 * schema validation, request/response streaming, WebSocket upgrade, mixins,
 * the 8 hook events and the error paths).
 *
 * It is the target of the integration suite (`test/kitchen-sink.test.ts`) and
 * can be served by the HTTP benchmark (`createKitchenSink({ adapter })`).
 */
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { AsterFlow, Logger } from '../../../core/src/index.ts'
import { adapters } from '../../../packages/adapter/src/index.ts'
import { Mixin, Plugin } from '../../../packages/plugin/src/index.ts'
import { AsterResponse } from '../../../packages/response/src/index.ts'
import { Method, RouteInspector } from '../../../packages/router/src/index.ts'
import { ApiKeyStrategy, authPlugin, BearerStrategy } from '../../../plugins/auth/src/index.ts'
import { compressionPlugin } from '../../../plugins/compression/src/index.ts'
import { cookiePlugin } from '../../../plugins/cookie/src/index.ts'
import { corsPlugin } from '../../../plugins/cors/src/index.ts'
import { csrfPlugin } from '../../../plugins/csrf/src/index.ts'
import { fsRoutingPlugin } from '../../../plugins/fs/src/index.ts'
import { helmetPlugin } from '../../../plugins/helmet/src/index.ts'
import { httpProxyPlugin } from '../../../plugins/http-proxy/src/index.ts'
import { JWT, jwtPlugin } from '../../../plugins/jwt/src/index.ts'
import { multipartPlugin } from '../../../plugins/multipart/src/index.ts'
import { openapiPlugin } from '../../../plugins/openapi/src/index.ts'
import { rateLimitPlugin } from '../../../plugins/rate-limit/src/index.ts'
import { sessionPlugin } from '../../../plugins/session/src/index.ts'
import { staticPlugin } from '../../../plugins/static/src/index.ts'
import { websocketPlugin } from '../../../plugins/websocket/src/index.ts'

const HERE = dirname(fileURLToPath(import.meta.url))

/** Secret shared by the JWT plugin and the auth bearer strategy (test-only value). */
export const KITCHEN_JWT_SECRET = 'kitchen-sink-secret-with-at-least-32-bytes!'
/** Session data kept by the `/session` route. */
declare module '../../../plugins/session/src/types/session.ts' {
  interface SessionData {
    /** Number of `/session` hits in this session. */
    visits?: number
  }
}

/** Secret used to sign cookies and sessions (test-only value). */
export const KITCHEN_COOKIE_SECRET = 'kitchen-sink-cookie-secret-32-bytes!!'
/** API key accepted by the `ApiKeyStrategy` of `/auth/me`. */
export const KITCHEN_API_KEY = 'kitchen-key'
/** Hook events recorded by the `kitchen` plugin, in the order they fire. */
export const KITCHEN_EVENTS = ['beforeInitialize', 'afterInitialize', 'onRequest', 'onResponse', 'onSend', 'onFinal', 'beforeClose', 'onClose'] as const
/** Name of one hook event recorded by the `kitchen` plugin. */
export type KitchenEvent = typeof KITCHEN_EVENTS[number]

/** Runtime that serves the kitchen sink (native adapters only). */
export type KitchenRuntime = 'bun' | 'node'

/** Options of {@link createKitchenSink}. */
export interface KitchenSinkOptions {
  /** Native adapter that serves the app. */
  adapter: KitchenRuntime
  /** Upstream origin for `/proxy/*` (`@asterflow/http-proxy`); defaults to an unreachable port so the proxy answers 502. */
  proxyTarget?: string
  /** Folder with `public/` and `routes/`; defaults to the one of this file. */
  directory?: string
  /** Logger of the app; defaults to a silent one (benchmarks and tests). */
  logger?: Logger
}

/** Logger that discards every line (load tests must not pay for console I/O). */
export class SilentLogger extends Logger {
  /** Drops the line. */
  protected override write(): void {}
}

/**
 * Per-app counters filled by the `kitchen` plugin: one entry per hook event.
 * Tests read it through `GET /kitchen/events`.
 */
export class KitchenEvents {
  readonly #counts = new Map<KitchenEvent, number>()

  /**
   * Counts one occurrence of `event`.
   *
   * @param event - Hook event that fired.
   */
  record(event: KitchenEvent): void {
    this.#counts.set(event, (this.#counts.get(event) ?? 0) + 1)
  }

  /** Snapshot of the counters (events that never fired are `0`). */
  snapshot(): Record<KitchenEvent, number> {
    return Object.fromEntries(KITCHEN_EVENTS.map((event) => [event, this.#counts.get(event) ?? 0])) as Record<KitchenEvent, number>
  }
}

/** Body of `POST /echo`, identical to the shared bench app so the `echo` scenario applies. */
const echoSchema = z.object({ name: z.string().min(1), age: z.number().int().min(0) })

/** Body accepted by the validated CRUD routes. */
const itemSchema = z.object({ name: z.string().min(1), qty: z.number().int().min(0) })

/**
 * Plugin that subscribes to all 8 hook events and adds a response mixin:
 * - every event increments `events`;
 * - `onRequest` short-circuits `GET /kitchen/blocked` with 403;
 * - `onResponse` stamps `x-kitchen-hooks`;
 * - the `AsterResponse.kitchen()` mixin answers `{ kitchen: true, ... }`.
 *
 * @param events - Counter store shared with the `/kitchen/events` route.
 */
function kitchenPlugin(events: KitchenEvents) {
  return Plugin.create({ name: 'kitchen' })
    .mixin(Mixin.into(AsterResponse).add({
      /**
       * Answers 200 with the payload tagged as served by the mixin.
       *
       * @param data - Extra fields merged into the body.
       */
      kitchen(this: AsterResponse, data: Record<string, unknown>) { return this.success({ kitchen: true, ...data }) }
    }))
    .on('beforeInitialize', () => { events.record('beforeInitialize') })
    .on('afterInitialize', () => { events.record('afterInitialize') })
    .on('onRequest', ({ request, response }) => {
      events.record('onRequest')
      if (request.getPathname() === '/kitchen/blocked') return response.forbidden({ blocked: true })
    })
    .on('onResponse', ({ response }) => {
      events.record('onResponse')
      response.setHeader('x-kitchen-hooks', 'on')
    })
    .on('onSend', () => { events.record('onSend') })
    .on('onFinal', () => { events.record('onFinal') })
    .on('beforeClose', () => { events.record('beforeClose') })
    .on('onClose', () => { events.record('onClose') })
}

/** Raw-body route: the core skips `getBody()` so the handler reads the live stream. */
const rawUpload = RouteInspector.extend(new Method({ path: '/stream/upload' }).type(Method.POST), { rawBody: true })
  .csrf(false)
  .handler(async ({ request, response }) => {
    const stream = request.getBodyStream()
    let bytes = 0
    let chunks = 0
    if (stream) for await (const chunk of stream) { bytes += chunk.byteLength; chunks++ }
    return response.success({ bytes, chunks: chunks > 0 })
  })

/**
 * Builds the kitchen-sink app on the given native adapter.
 *
 * @param options - Adapter, proxy upstream and logger.
 * @returns The app plus its hook counters.
 */
export function createKitchenSink(options: KitchenSinkOptions) {
  const events = new KitchenEvents()
  const jwt = new JWT({ secret: KITCHEN_JWT_SECRET, sign: { expiresIn: '15m' } })
  const driver = options.adapter === 'bun' ? adapters.bun : adapters.node
  const directory = options.directory ?? HERE
  const store = new Map<number, z.infer<typeof itemSchema>>()

  const app = new AsterFlow({ driver, logger: options.logger ?? new SilentLogger() })
    .use(kitchenPlugin(events))
    .use(helmetPlugin)
    .use(corsPlugin, { origin: ['https://app.kitchen.test'], credentials: true, exposedHeaders: ['x-kitchen-hooks'] })
    .use(cookiePlugin, { secrets: KITCHEN_COOKIE_SECRET })
    .use(sessionPlugin)
    .use(csrfPlugin, { secrets: KITCHEN_COOKIE_SECRET, mode: 'double-submit', allowUnboundTokens: true })
    .use(rateLimitPlugin, { limit: 1_000_000_000, window: 60_000 })
    .use(jwtPlugin, { secret: KITCHEN_JWT_SECRET, sign: { expiresIn: '15m' } })
    .use(authPlugin, {
      realm: 'kitchen',
      strategies: [
        new BearerStrategy({ jwt, toUser: (claims) => ({ id: String(claims.sub) }) }),
        new ApiKeyStrategy({ validate: (key) => key === KITCHEN_API_KEY ? { id: 'service' } : undefined })
      ]
    })
    .use(multipartPlugin, { limits: { fileSize: 1024 * 1024 } })
    .use(websocketPlugin)
    .use(httpProxyPlugin, { routes: { '/proxy': { target: options.proxyTarget ?? 'http://127.0.0.1:9', timeout: 2_000 } } })
    .use(staticPlugin, { root: join(directory, 'public'), prefix: '/assets', maxAge: 60 })
    .use(openapiPlugin, { info: { title: 'Kitchen sink', version: '1.0.0' } })
    .use(fsRoutingPlugin, { path: join(directory, 'routes') })
    .use(compressionPlugin, { threshold: 256 })

    // Hot paths shared with the micro/HTTP benchmarks.
    .controller(new Method({ path: '/ping' }).type(Method.GET).handler(({ response }) => response.success({ pong: true })))
    .controller(new Method({ path: '/users/:id.number' }).type(Method.GET).handler(({ response, url }) => response.success({ id: url.getParams().id })))
    .controller(new Method({ path: '/echo' }).type(Method.POST).csrf(false).schema(echoSchema).handler(({ response, schema }) => response.success(schema)))

    // Every HTTP method on one path, with typed params and validation.
    .controller(new Method({ path: '/items/:id.number' }).type(Method.GET).handler(({ response, url }) => {
      const item = store.get(url.getParams().id)
      return item ? response.success(item) : response.notFound({ error: 'missing' })
    }))
    .controller(new Method({ path: '/items/:id.number' }).type(Method.PUT).csrf(false).schema(itemSchema).handler(({ response, url, schema }) => {
      store.set(url.getParams().id, schema)
      return response.created(schema)
    }))
    .controller(new Method({ path: '/items/:id.number' }).type(Method.PATCH).csrf(false).schema(itemSchema.partial()).handler(({ response, url, schema }) => {
      const current = store.get(url.getParams().id)
      if (!current) return response.notFound({ error: 'missing' })
      const next = { ...current, ...schema }
      store.set(url.getParams().id, next)
      return response.success(next)
    }))
    .controller(new Method({ path: '/items/:id.number' }).type(Method.DELETE).csrf(false).handler(({ response, url }) => {
      return store.delete(url.getParams().id) ? response.noContent() : response.notFound({ error: 'missing' })
    }))
    .controller(new Method({ path: '/items' }).type([Method.HEAD, Method.OPTIONS]).handler(({ response }) => response.setHeader('x-items', String(store.size)).noContent()))

    // Streaming responses: async iterable and Web ReadableStream.
    .controller(new Method({ path: '/stream/sse' }).type(Method.GET).compression(false).handler(({ response }) => {
      async function* ticks() { for (let tick = 0; tick < 3; tick++) yield `data: ${tick}\n\n` }
      return response.stream(ticks(), { contentType: 'text/event-stream' })
    }))
    .controller(new Method({ path: '/stream/bytes' }).type(Method.GET).handler(({ response }) => response.stream(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('chunk-1;'))
        controller.enqueue(new TextEncoder().encode('chunk-2'))
        controller.close()
      }
    }), { contentType: 'text/plain' })))
    .controller(rawUpload)

    // Plugin-specific routes.
    .controller(new Method({ path: '/kitchen/mixin' }).type(Method.GET).handler(({ response }) => (response as AsterResponse & { kitchen(data: Record<string, unknown>): AsterResponse }).kitchen({ via: 'mixin' })))
    .controller(new Method({ path: '/kitchen/events' }).type(Method.GET).handler(({ response }) => response.success(events.snapshot())))
    .controller(new Method({ path: '/kitchen/blocked' }).type(Method.GET).handler(({ response }) => response.success({ reached: true })))
    .controller(new Method({ path: '/kitchen/large' }).type(Method.GET).handler(({ response }) => response.success({ text: 'kitchen '.repeat(200) })))
    .controller(new Method({ path: '/cookies' }).type(Method.GET)
      .cookies(z.object({ theme: z.enum(['dark', 'light']).default('light') }))
      .handler(({ request, response }) => response.cookie('seen', '1').success({ theme: request.cookies.theme })))
    .controller(new Method({ path: '/session' }).type(Method.POST).csrf(false).handler(async ({ request, response }) => {
      const session = await request.session()
      const visits = Number(session.get('visits') ?? 0) + 1
      session.set('visits', visits)
      return response.success({ visits })
    }))
    .controller(new Method({ path: '/csrf/token' }).type(Method.GET).handler(async ({ request, response }) => response.success({ token: await request.csrfToken() })))
    .controller(new Method({ path: '/csrf/protected' }).type(Method.POST).handler(({ response }) => response.success({ ok: true })))
    .controller(new Method({ path: '/limited' }).type(Method.GET).rateLimit({ limit: 2, window: 60_000 }).handler(({ request, response }) => response.success({ remaining: request.rateLimit?.remaining })))
    .controller(new Method({ path: '/jwt/me' }).type(Method.GET).jwt().handler(({ request, response }) => response.success({ sub: request.jwt.sub })))
    .controller(new Method({ path: '/auth/me' }).type(Method.GET).auth<{ id: string }>().handler(({ request, response }) => response.success({ id: request.user.id, via: request.auth.strategy })))
    .controller(new Method({ path: '/upload' }).type(Method.POST).csrf(false).multipart({ file: { required: true } }).handler(async ({ request, response }) => {
      const file = request.getFile('file')
      return response.success({ name: file.filename, size: file.size, field: request.body?.note })
    }))
    .controller(new Method({ path: '/ws/:room' }).ws({
      schema: z.object({ text: z.string() }),
      open(conn) { conn.json({ room: conn.params.room }) },
      message(conn, data) { conn.json({ echo: data.text }) }
    }))

    // Error paths: thrown error (500) and explicit status.
    .controller(new Method({ path: '/errors/throw' }).type(Method.GET).handler(() => { throw new Error('kitchen boom') }))
    .controller(new Method({ path: '/errors/teapot' }).type(Method.GET).handler(({ response }) => response.status(418).send('teapot')))

  return { app, events, jwt }
}

/** App type returned by {@link createKitchenSink}. */
export type KitchenSinkApp = ReturnType<typeof createKitchenSink>['app']
