import { ExampleSpec, type ExampleContext } from './ExampleSpec'

const ROUTER = 'import { Method } from \'@asterflow/router\''
const ZOD = 'import { z } from \'zod\''

/** Imports of an example: Method, extra lines and side-effect imports of the selected plugins it uses. */
const imports = (ctx: ExampleContext, plugins: readonly string[], extra: readonly string[] = []): string => [
  ROUTER,
  ...extra,
  ...plugins.filter((id) => ctx.has(id)).map((id) => `import '@asterflow/${id}'`)
].join('\n')

const libJwt = (ctx: ExampleContext, depth: number): string => `import { jwt } from '${ctx.fs ? '../'.repeat(depth) : '../'}lib/jwt'`

/** Route examples by id; each plugin references its own in `specs.ts`. */
export const EXAMPLES = {
  hello: new ExampleSpec({
    id: 'hello',
    plugin: null,
    method: 'GET',
    urlPath: '/',
    exportName: 'hello',
    summary: 'Minimal GET route at the root path.',
    render: (ctx) => `${imports(ctx, [])}

${ctx.exportPrefix('hello')}${ctx.route('GET', '/')}
  .handler(({ response }) => response.success({ message: 'Hello from AsterFlow!', data: {} }))
`
  }),

  upload: new ExampleSpec({
    id: 'upload',
    plugin: 'multipart',
    method: 'POST',
    urlPath: '/upload',
    exportName: 'upload',
    summary: 'File upload handled by @asterflow/multipart.',
    render: (ctx) => `${imports(ctx, ['multipart'])}
${ctx.has('csrf') ? '\n// @asterflow/csrf is enabled: send the token from GET /csrf/token as `X-CSRF-Token`.\n' : ''}
${ctx.exportPrefix('upload')}${ctx.route('POST', '/upload')}
  .multipart({
    avatar: { mimeTypes: ['image/png', 'image/jpeg'], maxSize: 5 * 1024 * 1024, required: true }
  })
  .handler(({ request, response }) => {
    const avatar = request.getFile('avatar')

    return response.success({
      message: 'Upload complete',
      data: { filename: avatar.filename, mimeType: avatar.mimeType, size: avatar.size }
    })
  })
`
  }),

  cookieSet: new ExampleSpec({
    id: 'cookie-set',
    plugin: 'cookie',
    method: 'GET',
    urlPath: '/cookies/set',
    exportName: 'cookieSet',
    summary: 'Sets a signed `greeting` cookie.',
    render: (ctx) => `${imports(ctx, ['cookie'])}

${ctx.exportPrefix('cookieSet')}${ctx.route('GET', '/cookies/set')}
  .handler(({ response }) => response
    .signedCookie('greeting', 'hello', { maxAge: 60 * 60 })
    .success({ message: 'Cookie set - now call GET /cookies/read', data: {} }))
`
  }),

  cookieRead: new ExampleSpec({
    id: 'cookie-read',
    plugin: 'cookie',
    method: 'GET',
    urlPath: '/cookies/read',
    exportName: 'cookieRead',
    summary: 'Reads and validates the signed cookie with a zod schema.',
    dependencies: ['zod'],
    render: (ctx) => `${imports(ctx, ['cookie'], [ZOD])}

${ctx.exportPrefix('cookieRead')}${ctx.route('GET', '/cookies/read')}
  // A tampered or unsigned \`greeting\` is dropped before validation.
  .cookies(z.object({ greeting: z.string().optional() }), { signed: ['greeting'] })
  .handler(({ request, response }) => response.success({ message: 'Cookie read', data: { greeting: request.cookies.greeting ?? null } }))
`
  }),

  sessionCounter: new ExampleSpec({
    id: 'session-counter',
    plugin: 'session',
    method: 'GET',
    urlPath: '/session/counter',
    exportName: 'sessionCounter',
    summary: 'Per-visitor counter stored in the server-side session.',
    render: (ctx) => `${imports(ctx, ['session'])}

declare module '@asterflow/session' {
  interface SessionData {
    views?: number
  }
}

${ctx.exportPrefix('sessionCounter')}${ctx.route('GET', '/session/counter')}
  .handler(async ({ request, response }) => {
    const session = await request.session()
    const views = (session.get('views') ?? 0) + 1
    session.set('views', views)
    return response.success({ message: 'Session updated', data: { views } })
  })
`
  }),

  csrfToken: new ExampleSpec({
    id: 'csrf-token',
    plugin: 'csrf',
    method: 'GET',
    urlPath: '/csrf/token',
    exportName: 'csrfToken',
    summary: 'Issues a CSRF token (and its cookie) for the client.',
    render: (ctx) => `${imports(ctx, ['csrf'])}

${ctx.exportPrefix('csrfToken')}${ctx.route('GET', '/csrf/token')}
  .handler(async ({ request, response }) => response.success({ message: 'Send it back as X-CSRF-Token', data: { csrfToken: await request.csrfToken() } }))
`
  }),

  csrfSubmit: new ExampleSpec({
    id: 'csrf-submit',
    plugin: 'csrf',
    method: 'POST',
    urlPath: '/csrf/submit',
    exportName: 'csrfSubmit',
    summary: 'POST protected by @asterflow/csrf (403 without a valid token).',
    render: (ctx) => `${imports(ctx, ['csrf'])}

// Protected automatically: unsafe methods need the cookie + \`X-CSRF-Token\` header (or a \`_csrf\` body field).
${ctx.exportPrefix('csrfSubmit')}${ctx.route('POST', '/csrf/submit')}
  .handler(({ response }) => response.success({ message: 'Form accepted', data: {} }))
`
  }),

  login: new ExampleSpec({
    id: 'login',
    plugin: 'jwt',
    method: 'POST',
    urlPath: '/auth/login',
    exportName: 'login',
    summary: 'Issues a JWT (roles: admin when username is "admin").',
    dependencies: ['zod'],
    render: (ctx) => `${imports(ctx, ['jwt', 'csrf', 'rate-limit'], [ZOD, libJwt(ctx, 3)])}

const Credentials = z.object({ username: z.string().min(1), password: z.string().min(1) })

// DEMO ONLY: every password is accepted. Replace with a real credential check.
${ctx.exportPrefix('login')}${ctx.route('POST', '/auth/login')}
  .schema(Credentials)${ctx.has('csrf')
      ? '\n  // Token login: the response carries a bearer token, not an ambient cookie.\n  .csrf(false)'
      : ''}${ctx.rateLimit('{ limit: 5, window: 60_000 }')}
  .handler(async ({ schema, response }) => {
    const roles = schema.username === 'admin' ? ['admin', 'user'] : ['user']
    const token = await jwt.sign({ sub: schema.username, roles })
    return response.success({ message: 'Logged in', data: { token, roles } })
  })
`
  }),

  me: new ExampleSpec({
    id: 'me',
    plugin: 'jwt',
    method: 'GET',
    urlPath: '/me',
    exportName: 'me',
    summary: 'Protected by `.jwt()`: send `Authorization: Bearer <token>`.',
    render: (ctx) => `${imports(ctx, ['jwt'])}

${ctx.exportPrefix('me')}${ctx.route('GET', '/me')}
  .jwt()
  .handler(({ request, response }) => response.success({ message: 'Authenticated', data: { sub: request.jwt.sub } }))
`
  }),

  admin: new ExampleSpec({
    id: 'admin',
    plugin: 'auth',
    method: 'GET',
    urlPath: '/admin',
    exportName: 'admin',
    summary: 'Requires the `admin` role (`.auth({ roles })`).',
    render: (ctx) => `${imports(ctx, ['auth'])}

${ctx.exportPrefix('admin')}${ctx.route('GET', '/admin')}
  .auth({ roles: ['admin'] })
  .handler(({ request, response }) => response.success({ message: 'Welcome, admin', data: { strategy: request.auth.strategy, roles: request.auth.roles } }))
`
  }),

  limited: new ExampleSpec({
    id: 'limited',
    plugin: 'rate-limit',
    method: 'GET',
    urlPath: '/limited',
    exportName: 'limited',
    summary: 'Per-route override: 3 requests every 10 seconds.',
    render: (ctx) => `${imports(ctx, ['rate-limit'])}

${ctx.exportPrefix('limited')}${ctx.route('GET', '/limited')}
  .rateLimit({ limit: 3, window: 10_000 })
  .handler(({ request, response }) => response.success({ message: 'Within the limit', data: { remaining: request.rateLimit?.remaining ?? null } }))
`
  }),

  health: new ExampleSpec({
    id: 'health',
    plugin: 'rate-limit',
    method: 'GET',
    urlPath: '/health',
    exportName: 'health',
    summary: 'Health check excluded from rate limiting (`.rateLimit(false)`).',
    render: (ctx) => `${imports(ctx, ['rate-limit'])}

${ctx.exportPrefix('health')}${ctx.route('GET', '/health')}
  .rateLimit(false)
  .handler(({ response }) => response.success({ message: 'ok', data: {} }))
`
  }),

  publicCors: new ExampleSpec({
    id: 'public-cors',
    plugin: 'cors',
    method: 'GET',
    urlPath: '/public',
    exportName: 'publicCors',
    summary: 'Per-route CORS override: any origin, no credentials.',
    render: (ctx) => `${imports(ctx, ['cors'])}

${ctx.exportPrefix('publicCors')}${ctx.route('GET', '/public')}
  .cors({ origin: '*', credentials: false })
  .handler(({ response }) => response.success({ message: 'Readable from any origin', data: {} }))
`
  }),

  pets: new ExampleSpec({
    id: 'pets',
    plugin: 'openapi',
    method: 'GET',
    urlPath: '/pets',
    exportName: 'pets',
    summary: 'Documented route; see /docs and /openapi.json.',
    dependencies: ['zod'],
    render: (ctx) => `${imports(ctx, ['openapi'], [ZOD])}

const Pet = z.object({ id: z.number().int(), name: z.string() })

${ctx.exportPrefix('pets')}${ctx.route('GET', '/pets')}
  .openapi({
    summary: 'List pets',
    tags: ['pets'],
    responses: { 200: z.array(Pet) }
  })
  .handler(({ response }) => response.success([{ id: 1, name: 'Rex' }]))
`
  }),

  proxy: new ExampleSpec({
    id: 'proxy',
    plugin: 'http-proxy',
    method: 'GET',
    urlPath: '/proxy/example',
    exportName: 'proxyExample',
    summary: 'Route-level proxy to PROXY_TARGET (placeholder upstream).',
    render: (ctx) => `${imports(ctx, ['http-proxy'])}

// Forwards to PROXY_TARGET (default http://127.0.0.1:4000, a placeholder: start
// your upstream there or change .env). GET /proxy/example -> <target>/
${ctx.exportPrefix('proxyExample')}${ctx.route('GET', '/proxy/example')}
  .proxy({
    target: process.env.PROXY_TARGET ?? 'http://127.0.0.1:4000',
    rewrite: { '^/proxy/example': '/' }
  })
  .handler(({ response }) => response.success({ message: 'never runs', data: {} }))
`
  }),

  wsEcho: new ExampleSpec({
    id: 'ws-echo',
    plugin: 'websocket',
    method: 'GET',
    urlPath: '/ws/echo/:room',
    exportName: 'wsEcho',
    summary: 'WebSocket echo + room broadcast (`ws://localhost:$PORT/ws/echo/lobby`, PORT defaults to 3333).',
    dependencies: ['zod'],
    render: (ctx) => `${imports(ctx, ['websocket'], [ZOD])}

${ctx.exportPrefix('wsEcho')}${ctx.route('GET', '/ws/echo/:room')}
  .ws({
    // Invalid messages are rejected before \`message\` runs.
    schema: z.object({ text: z.string().max(500) }),
    open(conn) {
      const room = conn.params.room ?? 'lobby'
      conn.join(room)
      conn.json({ joined: room })
    },
    message(conn, data) {
      conn.json({ echo: data })
      conn.publish(conn.params.room ?? 'lobby', { from: conn.id, data }, { exceptSelf: true })
    }
  })
`
  })
} as const
