## STATUS: DONE (score 10/10/10, 100% lines)

Data: 2026-11-16 (segunda limpeza, pós core rodada 2)

- `bun test --coverage test/static*.test.ts test/compression-static.test.ts`: 84 pass / 0 fail, 564 expects; % Lines 100.00 em todos os arquivos de plugins/static/src.
- tstyche 4/4, eslint limpo, typecheck sem erros nos caminhos do plugin; suíte completa `bun test test`: 1559 pass / 0 fail.
- (1) O plugin não registra mixins (nada a marcar com `once`); teste de registro duplo com dois prefixos/configs em test/static-cleanup2.test.ts.
- (2) body() mantém leitura por fd (proteção TOCTOU: Bun.file(path) reabriria pelo nome após a checagem ino/dev) — decisão documentada no JSDoc.
- (3) usa request.getPath()/getSearch().
- coreRequests restantes: nenhum novo.

## STATUS: DONE (score 10/10/10, 100% lines)

Data: 2026-11-16

- `bun test --coverage test/static*.test.ts`: 49 pass / 0 fail, 378 expects; % Lines 100.00 em todos os arquivos de plugins/static/src (MimeTypes, StaticConditional, StaticFile, StaticRange, StaticServer, index, types/static).
- `test/compression-static.test.ts`: 30 pass / 0 fail.
- Suite completa `bun test test`: 1483 pass / 0 fail (59 arquivos).
- tstyche test-d/static.test-d.ts: 4/4; eslint escopado limpo; typecheck sem erros em paths do static.

### coreRequests restantes
- ~~Bun `slice().exists()` (core round 2): trocar leitura via fd por `Bun.file().slice()` — TODO em `StaticServer.body()`.~~ — resolvido em cleanup 2 (ver item 2): TODO removido; leitura via fd mantida de propósito (TOCTOU).
- Bun.serve descarta Content-Length em respostas stream (chunked).

## STATUS: CLEANUP round 1 (fix) aplicado — aguardando review

Data: 2026-11-16

Cleanup (adoção das APIs do core, core-fixes.md):
- 304 via `response.notModified()`; `StaticResponse` (mixin serialize + WeakSet) removido, junto com `.mixin(...)` no index e a menção no README.
- `.requires<{ root: string }>()`: `app.use(staticPlugin)` / `use(staticPlugin, {})` são erro de compilação (tstyche); checagem ROOT_REQUIRED em runtime mantida.
- `StaticRequest = Pick<AnyAsterRequest, ...>`; tstyche confirma que `handle` aceita `AnyAsterRequest`.
- HEAD: retorno antecipado (fecha o fd, corpo vazio + Content-Length explícito); o core (`asHead()`) descarta o corpo. Range ignorado no HEAD (comportamento mantido).
- ~~TODO(core round 2) em `StaticServer.body()`: o plugin lê pelo fd (`createReadStream`) em vez de `Bun.file().slice()` por causa do bug `slice().exists()`; trocar quando o fix entrar.~~ — resolvido em cleanup 2 (ver item 2).

Checks: `bun test --coverage test/static*.test.ts test/compression-static.test.ts` 79 pass / 0 fail, 100.00% lines em todo plugins/static/src; tstyche 4/4; eslint limpo; typecheck sem erros no static.

### coreRequests restantes
- Bun.serve descarta Content-Length em respostas stream (chunked) — já anotado no teste HTTP real.

## STATUS: CLEANUP round 2 (fix) aplicado — aguardando review

Data: 2026-11-16

- (1) `{ once: true }`: N/A — o plugin não tem mixins (StaticResponse removido no cleanup 1). Dupla registração coberta por test/static-cleanup2.test.ts (dois `use(staticPlugin)` com root/prefix/maxAge diferentes; cada prefixo serve só o seu root com seu Cache-Control; fora dos dois = 404; `StaticServer.for` distinto por config) e pelo matrix HTTP (/static + /pre).
- (2) TODO(core round 2) resolvido: mantida leitura pelo fd (createReadStream) de propósito — `Bun.file(path).slice()` reabriria pelo nome após a checagem ino/dev de `open()` (TOCTOU) e só existiria no Bun. Testes de range: inteiro, parcial, último byte, 416; arquivo trocado/removido já coberto em static.test.ts.
- (3) `splitUrl` removido; `handle()` usa `request.getPath()`/`getSearch()` (StaticRequest = Pick<'getPath'|'getSearch'|'getMethod'|'getHeaders'>). Testes: `?x=1#f`, 301 mantém `?x=1`, `%3F` no nome.

Checks: `bun test --coverage test/static*.test.ts test/compression-static.test.ts` 84 pass / 0 fail, 100.00% lines em plugins/static/src; tstyche 4/4; eslint limpo; typecheck sem erros no static.

### coreRequests restantes
- Bun `slice().exists()`: resolvido no core (não usado pelo plugin, ver item 2).
- Bun.serve descarta Content-Length em respostas stream (chunked).
