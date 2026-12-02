import { EXAMPLES } from './examples'
import { PluginSpec } from './PluginSpec'

const SECURE = 'process.env.NODE_ENV === \'production\''

const STATIC_INDEX = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>AsterFlow</title>
  </head>
  <body>
    <h1>Served by @asterflow/static</h1>
    <p>Edit <code>public/index.html</code>.</p>
  </body>
</html>
`

const JWT_LIB = `import { JWT } from '@asterflow/jwt'
import { env } from './env'

// Shared signer/verifier: route handlers sign with it, and BearerStrategy
// (@asterflow/auth) verifies with it. JWT_SECRET comes from .env (never commit it).
export const jwt = new JWT({ secret: env.require('JWT_SECRET'), sign: { expiresIn: '15m' } })
`

/** The 15 official plugins, in display order. */
export const PLUGIN_SPECS: readonly PluginSpec[] = [
  new PluginSpec({
    id: 'fs',
    packageName: '@asterflow/fs',
    importName: 'fsRoutingPlugin',
    category: 'routing',
    description: 'File system-based routing - routes are discovered from a routes/ directory.',
    order: 75,
    options: () => '',
    usageNote: 'Run `asterflow generate` (or `asterflow generate --watch`) after adding/removing files under src/routes/ - it writes src/routes.gen.ts, which registers `globalThis.__ASTERFLOW_ROUTES__` via side-effect import.'
  }),
  new PluginSpec({
    id: 'multipart',
    packageName: '@asterflow/multipart',
    importName: 'multipartPlugin',
    category: 'data',
    description: 'multipart/form-data parsing (file uploads), with per-route type-safe field criteria.',
    order: 55,
    options: () => '{ limits: { fileSize: 10 * 1024 * 1024 } }',
    usageNote: 'Build upload routes with new Method().type(Method.POST).multipart({...}).handler(...) (with @asterflow/fs the path comes from the file; otherwise new Method({ path }).type(Method.POST)) - see the /upload example.',
    examples: [EXAMPLES.upload]
  }),
  new PluginSpec({
    id: 'cors',
    packageName: '@asterflow/cors',
    importName: 'corsPlugin',
    category: 'security',
    description: 'CORS headers and preflight handling, with per-route `.cors()` overrides.',
    order: 10,
    options: () => '{ origin: [process.env.CORS_ORIGIN ?? \'http://localhost:5173\'], credentials: true }',
    env: [{ name: 'CORS_ORIGIN', description: 'Frontend origin allowed to call the API with credentials', secret: false, example: 'http://localhost:5173' }],
    notes: ['Register before rate-limit so preflight requests do not use quota.'],
    usageNote: 'Allowed origin comes from CORS_ORIGIN; override per route with .cors({...}) or .cors(false).',
    examples: [EXAMPLES.publicCors]
  }),
  new PluginSpec({
    id: 'helmet',
    packageName: '@asterflow/helmet',
    importName: 'helmetPlugin',
    category: 'security',
    description: 'Security headers (CSP, HSTS, X-Frame-Options...) with secure defaults.',
    order: 15,
    options: () => '',
    notes: ['No example route: it applies headers to every response. Tune the CSP if you serve HTML (e.g. the /docs page needs app.openapi.cspHash()).'],
    usageNote: 'Applies security headers globally; customize with .use(helmetPlugin, { contentSecurityPolicy: {...} }).'
  }),
  new PluginSpec({
    id: 'rate-limit',
    packageName: '@asterflow/rate-limit',
    importName: 'rateLimitPlugin',
    category: 'security',
    description: 'Request rate limiting (fixed/sliding window) with per-route overrides.',
    order: 20,
    options: () => '{ limit: 100, window: 60_000 }',
    notes: ['Register before body-parsing plugins so abusive requests are rejected early.'],
    usageNote: 'Global default 100 req/min; override per route with .rateLimit({...}) or .rateLimit(false).',
    examples: [EXAMPLES.limited, EXAMPLES.health]
  }),
  new PluginSpec({
    id: 'cookie',
    packageName: '@asterflow/cookie',
    importName: 'cookiePlugin',
    category: 'state',
    description: 'Cookie parsing, signed cookies with secret rotation and typed `.cookies()` validation.',
    order: 30,
    options: () => `{ secrets: [env.require('COOKIE_SECRET')], defaults: { secure: ${SECURE} } }`,
    env: [{ name: 'COOKIE_SECRET', description: 'Signs cookies (>= 32 bytes). Prepend a new one to rotate.', secret: true }],
    usageNote: 'Set with response.cookie/signedCookie, read with .cookies(zodSchema) or request.getCookie.',
    examples: [EXAMPLES.cookieSet, EXAMPLES.cookieRead]
  }),
  new PluginSpec({
    id: 'session',
    packageName: '@asterflow/session',
    importName: 'sessionPlugin',
    category: 'state',
    description: 'Server-side sessions: signed opaque ID cookie, pluggable store, idle/absolute timeouts.',
    order: 35,
    requires: ['cookie'],
    options: () => `{ cookieName: 'sid', cookie: { secure: ${SECURE} } }`,
    notes: ['Reuses the @asterflow/cookie secrets. The default MemoryStore is per-process: use a shared store in production.'],
    usageNote: 'const session = await request.session(); session.get/set(...). Declare keys in `interface SessionData`.',
    examples: [EXAMPLES.sessionCounter]
  }),
  new PluginSpec({
    id: 'csrf',
    packageName: '@asterflow/csrf',
    importName: 'csrfPlugin',
    category: 'security',
    description: 'CSRF protection: signed double-submit tokens, Origin and Fetch Metadata checks.',
    order: 40,
    requires: ['cookie'],
    suggests: ['session'],
    // With @asterflow/session the tokens are bound to it; without a session there is nothing to bind them to.
    options: (ctx) => `{ secrets: env.require('CSRF_SECRET'), ${ctx.has('session') ? '' : 'allowUnboundTokens: true, '}cookie: { secure: ${SECURE} } }`,
    env: [{ name: 'CSRF_SECRET', description: 'Signs CSRF tokens (>= 32 bytes).', secret: true }],
    notes: ['Every POST/PUT/PATCH/DELETE now needs a token: get one from GET /csrf/token and send it as X-CSRF-Token.', 'With @asterflow/session the tokens are bound to the session. With sessions of your own, replace `allowUnboundTokens` by `sessionId`.'],
    usageNote: 'await request.csrfToken() issues a token; unsafe methods are verified automatically; opt out per route with .csrf(false).',
    examples: [EXAMPLES.csrfToken, EXAMPLES.csrfSubmit]
  }),
  new PluginSpec({
    id: 'jwt',
    packageName: '@asterflow/jwt',
    importName: 'jwtPlugin',
    category: 'security',
    description: 'JSON Web Tokens: sign/verify (HS/RS/ES/EdDSA, JWKS) and `.jwt()` route guards.',
    order: 45,
    options: () => '{ secret: env.require(\'JWT_SECRET\'), sign: { expiresIn: \'15m\' } }',
    env: [{ name: 'JWT_SECRET', description: 'HMAC secret for HS256 tokens (>= 32 bytes).', secret: true }],
    usageNote: 'Protect routes with .jwt(); sign tokens with the shared instance in src/lib/jwt.ts (or app.jwt.sign).',
    examples: [EXAMPLES.login, EXAMPLES.me],
    files: () => [{ path: 'src/lib/jwt.ts', content: JWT_LIB }]
  }),
  new PluginSpec({
    id: 'auth',
    packageName: '@asterflow/auth',
    importName: 'authPlugin',
    category: 'security',
    description: 'Authentication strategies (Bearer JWT, API key) with role/scope guards via `.auth()`.',
    order: 50,
    requires: ['jwt', 'cookie'],
    extraImports: ['BearerStrategy'],
    options: () => '{ strategies: [new BearerStrategy({ jwt })] }',
    entryImports: () => ['import { jwt } from \'./lib/jwt\''],
    usageNote: 'Guard routes with .auth({ roles: [...], scopes: [...] }); roles are read from the `roles` JWT claim.',
    examples: [EXAMPLES.admin]
  }),
  new PluginSpec({
    id: 'openapi',
    packageName: '@asterflow/openapi',
    importName: 'openapiPlugin',
    category: 'docs',
    description: 'OpenAPI 3.1 document from your routes and zod schemas, plus a Scalar /docs page.',
    order: 60,
    // No `securitySchemes`: the openapi plugin already registers `bearerAuth` from auth/jwt.
    options: () => '{ info: { title: \'AsterFlow API\', version: \'0.1.0\' } }',
    notes: ['Serves GET /openapi.json and GET /docs. Every registered route is documented automatically (path, method, params, .schema() body/query, inferred auth); .openapi({...}) is optional enrichment (summary, tags, responses, hide).'],
    usageNote: 'Every route is documented automatically; optionally enrich one with .openapi({ summary, tags, responses }); browse /docs on your PORT (default 3333).',
    examples: [EXAMPLES.pets]
  }),
  new PluginSpec({
    id: 'websocket',
    packageName: '@asterflow/websocket',
    importName: 'websocketPlugin',
    category: 'realtime',
    description: 'WebSocket routes with `.ws()`: typed params/messages, rooms and broadcast.',
    order: 65,
    options: () => '',
    notes: ['Needs an adapter with HTTP upgrade support (bun, node, express, fastify). Restrict browser origins with `origins`.'],
    usageNote: 'Declare sockets with new Method().type(Method.GET).ws({ open, message, close }); broadcast with app.websocket.',
    examples: [EXAMPLES.wsEcho]
  }),
  new PluginSpec({
    id: 'http-proxy',
    packageName: '@asterflow/http-proxy',
    importName: 'httpProxyPlugin',
    category: 'delivery',
    description: 'Reverse proxy: prefix routes or per-route `.proxy()` to an upstream, streaming bodies.',
    order: 70,
    options: () => '{ routes: { \'/upstream\': process.env.PROXY_TARGET ?? \'http://127.0.0.1:4000\' } }',
    env: [{ name: 'PROXY_TARGET', description: 'Upstream base URL for the proxy examples (placeholder).', secret: false, example: 'http://127.0.0.1:4000' }],
    notes: ['/upstream/* and /proxy/example forward to PROXY_TARGET - a placeholder: point it at a real service.'],
    usageNote: 'Prefix proxies live in `routes`; per-route proxies use .proxy({ target, rewrite }).',
    examples: [EXAMPLES.proxy]
  }),
  new PluginSpec({
    id: 'static',
    packageName: '@asterflow/static',
    importName: 'staticPlugin',
    category: 'delivery',
    description: 'Static file serving with ETag, ranges, precompressed files and SPA fallback.',
    order: 80,
    options: () => '{ root: \'./public\', prefix: \'/static\' }',
    notes: ['Files in public/ are served under /static (e.g. /static/index.html). Unknown paths fall through to the router.'],
    usageNote: 'Serves ./public under /static; set `spa: \'index.html\'` for single-page apps.',
    files: () => [{ path: 'public/index.html', content: STATIC_INDEX }]
  }),
  new PluginSpec({
    id: 'compression',
    packageName: '@asterflow/compression',
    importName: 'compressionPlugin',
    category: 'delivery',
    description: 'gzip/brotli/deflate/zstd response compression negotiated from Accept-Encoding.',
    order: 90,
    options: () => '{ threshold: 1024 }',
    notes: ['Registered last so it compresses what the other plugins produce. No example route: opt out per route with .compression(false).'],
    usageNote: 'Responses over 1 KiB are compressed; tune per route with .compression({...}) or .compression(false).'
  })
]
