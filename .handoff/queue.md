# Fila: itens ainda não iniciados

Todos usam `workflows/plugin-generic.js`, **um workflow por plugin**, com `args = { repo: "/home/ashu/Documents/AsterFlow/AsterFlow", name, brief }`. Os pacotes já existem em `plugins/<nome>`, com `package.json`, `tsconfig.json` e `src/index.ts` placeholder, e estão instalados como workspaces. O `websocket` já tem `ws` e `@types/ws`.

Antes de lançar, acrescente ao `brief` a **API nova do core** que o core-runtime entregar: streaming, `getBodyStream`, upgrade, `close()`, `onSend` e `getIp`. Ver `core-runtime.md`.

## Dependem do cookie (lançar quando `@asterflow/cookie` chegar a 10)

### auth
Depends on @asterflow/cookie (read plugins/cookie first and reuse its classes for the cookie token source). JWT verification and signing with WebCrypto/node:crypto (HS256/384/512, RS256, ES256, EdDSA if feasible), exp/nbf/iat/iss/aud checks with clockTolerance, JWKS URL support with kid lookup and cache. Strategies: bearer JWT, API key (header/query, timing-safe compare, async validate fn). Token sources: Authorization header, cookie. Typed request.user (generic per plugin config or declare module augmentation). Route guards via route extension (e.g. .auth({ roles, scopes, optional })) and/or a Middleware; 401 with WWW-Authenticate vs 403 semantics, never leaking verification details. Security first: alg confusion protection (no 'none', algorithm allowlist bound to key type).
**Decisão do usuário:** a parte JWT deve vir de `@asterflow/jwt` (dependência `workspace:../jwt`), não reimplementada. Se o jwt ainda não estiver em 10, o auth deve consumir a API pública dele e registrar o que faltar.

### session
Server-side sessions on top of @asterflow/cookie (signed session-id cookie via its CookieSigner). Pluggable async SessionStore interface (get/set/destroy/touch) with MemoryStore (TTL cleanup with unref'd timer, max entries), typed request.session (generic via config or declare module), lazy load (only touch the store when the session is accessed), save only when modified (or rolling), regenerate() (session fixation protection, OWASP Session Management Cheat Sheet), destroy(), cookie options (httpOnly, secure, sameSite, maxAge, domain/path), absolute and idle timeouts. Persist in onSend (core-runtime hook) so it also happens on error responses, or document the fallback. Equivalents: express-session, @fastify/session.

### csrf
CSRF protection for unsafe methods (POST/PUT/PATCH/DELETE). Modes: (1) signed double-submit cookie token (OWASP CSRF Prevention Cheat Sheet: HMAC-bound to the session id when @asterflow/session is present), (2) synchronizer token stored in the session. Plus defense in depth: Fetch Metadata (Sec-Fetch-Site) and Origin/Referer verification with an allowlist. Token read from header (X-CSRF-Token) or form field/body; request.csrfToken() generator; per-route opt-out via route extension; 403 via errorBody with a stable code. Note csurf is deprecated: cite why and avoid its pitfalls. Uses @asterflow/cookie (and optionally session).

## Dependem do core-runtime (lançar quando o core-runtime chegar a 10)

### compression
Negotiated response compression: br, gzip, deflate, zstd (when node:zlib supports it, Node >= 22.15/23.8), with Accept-Encoding q-values parsing (RFC 9110 §12.5.3), threshold in bytes, content-type filter (compressible types, skip already-compressed formats, images/video), skip on Cache-Control: no-transform, skip on HEAD/204/304, Vary: Accept-Encoding, removal/adjustment of Content-Length, ETag weakening. Streaming bodies compressed as streams (core-runtime streaming API). Quality/level options per encoding; per-route disable via route extension. Built on the core onSend hook or a serialize mixin. Equivalents: compression, @fastify/compress, hono/compress.

### static
Static files from a root directory under a prefix: path traversal protection (normalize, reject `..`, null bytes, symlink policy), dotfiles policy, index files, extension fallbacks, ETag (weak, mtime+size) and Last-Modified with conditional requests (If-None-Match/If-Modified-Since → 304), Range requests (RFC 9110 §14: single range, 206, 416, If-Range), precompressed .br/.gz variants when accepted, Cache-Control (maxAge, immutable for hashed assets), content-type by extension, HEAD support, SPA fallback option. Streams files using the core-runtime streaming API (Bun.file on Bun). Equivalents: serve-static, @fastify/static, hono/serve-static.

### http-proxy
Reverse proxy routes to upstream servers: per-route target via route extension or a config map of prefix → target, path rewrite, streaming request and response bodies in both directions (core-runtime getBodyStream + streaming response), hop-by-hop header removal (RFC 9110 §7.6.1: Connection, Keep-Alive, TE, Trailer, Transfer-Encoding, Upgrade, Proxy-*), X-Forwarded-For/Proto/Host and Forwarded (RFC 7239) handling, Host header policy (changeOrigin), timeouts and AbortSignal on client disconnect, upstream error → 502/504 via errorBody, request/response header rewrite hooks, redirect Location rewrite, no SSRF via user-controlled targets (document). Equivalents: http-proxy-middleware, @fastify/http-proxy.

### websocket
WebSocket routes on Node, Bun, Express and Fastify. Node/Express/Fastify use the `ws` package (already installed) attached to the core-runtime upgrade API; Bun uses native Bun.serve websocket handlers. Route API (e.g. `.ws({ open, message, close, error })` route extension or a WebSocketRouter class), typed messages with optional schema validation (zod/tsh), request context (params, headers, user from other plugins) available on open, origin check option (CSWSH protection), maxPayload, backpressure, ping/pong heartbeat with unref'd timers, graceful close on app.close(), per-app connection registry with broadcast/rooms. RFC 6455 compliance for handshake errors (400/426). Tests with real servers on port 0 for Node and Bun.

## Depois de jwt e auth estarem em 10
Refatorar o `auth` para depender de `@asterflow/jwt` e remover a criptografia duplicada. Usar o ciclo completo de revisão (workflow genérico, `name: auth`, brief de refatoração).
