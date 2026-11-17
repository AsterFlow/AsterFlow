## STATUS: DONE (score 10/10/10, 100% lines)

Data: 2026-11-16. Fase de testes extensivos concluída.
- `bun test --coverage test/http-proxy*.test.ts`: 63 pass / 0 fail; 100.00% linhas (e funções) em todos os arquivos de plugins/http-proxy/src (ClientConnection, ForwardedHeaders, HopByHop, HttpProxy, ProxyError, ProxyRouter, proxyExtension, index, types/proxy).
- tstyche: 5/5 testes, 38 asserções. eslint escopado limpo. typecheck sem erros em caminhos do http-proxy.
- Suite completa `bun test test`: 1566 pass / 1 fail (falha em test/websocket.test.ts, timeout de outro workflow; não é do http-proxy).
- coreRequests restantes: nenhum obrigatório. Opcional: expor protocolo/host do cliente no AsterRequest para remover ClientConnection.

---

# plugin-http-proxy — status

Estado: FIX round 1 (resume) aplicado em 2026-11-16. Checks escopados verdes:
61 bun tests, 100% linhas em plugins/http-proxy/src, tstyche 5/5, eslint e typecheck limpos.

## Design
- `onRequest` (antes do 404 / getBody): rota com `.proxy()` vence o mapa `routes` (prefixo mais longo, limite de segmento).
- `ProxyRouter` montado uma vez por app no `beforeInitialize` (WeakMap por contexto do plugin); valida alvos fixos, regex de `rewrite` e `.proxy()` de `app.routes()` -> erro no `listen()`.
- Caminho quente: `mayMatch(getPath())` (startsWith nos prefixos; sempre true com prefixo `/` ou path com `.`, `%2e`, `\`); `normalizePath` (URL) só para esses candidatos; `getSearch()` repassado.
- `HttpProxy.run`: fetch em streaming nos dois sentidos, `redirect: manual`, timeouts 504, abort por `request.signal` (ClientAbort -> 499 em debug), listener removido em `finish()`.
- Set-Cookie: cada linha via `response.appendCookie(line)` (sem dedupe).
- Content-Length do cliente repassado quando o corpo é o stream cru.
- Segurança: Forwarded/X-Forwarded-* removidos por padrão, hop-by-hop + Connection, framing re-sanitizado após hooks, allowedHosts para alvo dinâmico, path atribuído a pathname, dot-segments 403, Location reescrito só na origem do alvo.
- API pública: httpProxyPlugin, HttpProxy, ProxyRouter, ProxyError, ProxyErrorCodes + tipos. ClientConnection/HopByHop/ForwardedHeaders internos.

## Issues do round anterior
Todos resolvidos (Set-Cookie, request.signal, getPath/getSearch, fast path, router no beforeInitialize, Content-Length, 499 documentado, exports, type tests).

## coreRequests
Nenhum. (Opcional: expor protocolo/host do cliente no AsterRequest para remover ClientConnection.)
