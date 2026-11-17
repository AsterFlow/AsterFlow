## STATUS: DONE (score 10/10/10, 100% lines)
- Data: 2026-11-17.
- Cobertura: todos os 12 arquivos de plugins/websocket/src com 100.00% lines / 100.00% funcs (58 testes, 0 fail).
- tstyche test-d/websocket.test-d.ts: 11/11; eslint escopado limpo; typecheck sem erros nos caminhos do websocket.
- Flaky "client reset ... Node rejection": 30/30 com 4 busy loops (--rerun-each 30).
- Suite completa `bun test test`: 1726 pass, 0 fail (75 arquivos).
- coreRequests pendentes: nenhum.

# plugin-websocket — status buffer

## Design (atual)
- `websocketPlugin` (plugins/websocket/src/index.ts): `.ws(options)` na rota (RouteExtensions.ws), `app.websocket` (WebSocketHub: conexões, rooms, publish/broadcast, closeAll).
- `WebSocketUpgrader` (um por app, `beforeInitialize` -> `start`, `onClose` -> `stop`): registra `driver.onUpgrade`; Node usa `ws` (noServer, um WebSocketServer por maxPayload efetivo) + Heartbeat; Bun usa `upgrades.replaceBunWebSocket(new BunSocketHandler(this))` e no `stop()` faz `clearBunWebSocket()` (só se o handler registrado ainda é o deste upgrader).
- `WebSocketRouter.match(app, request)` usa `app.matchRoute('GET', pathname)` (sem reminist/store/ast/setParser). `WebSocketRouter.resolve()` lê `match.params` dentro do try do handshake; erro (ErrorLog do core) -> `WebSocketError(400, 'WS_INVALID_PARAMS')`; rota dinâmica -> `request.url = match.url`.
- Recusas: Node escreve a resposta crua (com `socket.once('error', destroy)`); Bun guarda a recusa e o `onRequest` a devolve via `errorBody`.
- `WebSocketApp = Pick<AnyAsterflow, 'driver' | 'matchRoute'>`: o app do plugin passa sem cast.
- Params tipados: `WebSocketParams<Path>` mapeia `:id.number`/`.boolean`/`.array` (Params agora `Record<string, unknown>`).

## Fix round 1 (resume) — resolvido
- matchRoute no lugar da busca interna; params no try (400 em vez de rejeição/hang); replace/clearBunWebSocket por app; tipo do app sem reminist; error listener no socket da recusa Node.
- Testes: typed param válido/inválido em node/express/fastify e Bun; dois apps Bun com handlers independentes, close limpa, novo listen registra outro; WebSocketRouter testado com app real (sem mocks de reminist); `delay()` removido (gate por promise); casts `as unknown as LooseApp` removidos.

## Resume pós core round 4 — resolvido
- `WebSocketRouter.resolve`: `err instanceof ErrorLog` (re-exportado por `asterflow`) inline em `resolve()` (o `static #isParseError` intermediário saiu no fix round 2); o `isParseError` público por formato e o TODO(core) saíram. Não usa `tryParams()` de propósito: ele embrulha qualquer erro em `ErrorLog('E_PARAMS')`, e uma falha interna deve continuar 500 (log no `reject`).
- `WebSocketCoreMatch = RouteMatch<Entry, Record<string, unknown>>` (genérico do core): `request.url = route.match.url` sem cast.
- `WebSocketOriginPolicy` função: `(origin, request: WebSocketRequest | undefined)`; cast removido do `checkOrigin`; tstyche + teste runtime com predicado sem pedido.
- Teste flaky "client reset ... Node rejection": não reproduziu (30x isolado e 10x o arquivo inteiro com 4 busy loops). Análise: no Bun e no Node o callback do end(), o 'error' e o 'close' saem todos no mesmo ciclo (antes do setImmediate) depois do write com erro síncrono, então a destruição em si é determinística; o ponto frágil era a espera por polling (`until`, prazo de 5s = timeout do bun test) e recursos vazados (Socket/HttpServer, upgrader sem stop em falha). Agora: promise no 'close' registrada antes do handle(), `autoDestroy: true` explícito, cleanup em `finally`; `until` com prazo de 4s (falha nomeia a condição). Obs.: `events.once(socket,'close')` não serve — rejeita no 'error' emitido pelo reset.

## Fix round 2 (pós core round 4)
- `#isParseError` removido: `resolve()` faz `if (err instanceof ErrorLog) throw new WebSocketError(400, 'WS_INVALID_PARAMS', ...)` inline.
- Mantidos: `RouteMatch<Entry, Record<string, unknown>>` genérico (sem cast em `match.url`); `WebSocketOriginPolicy` com `request: WebSocketRequest | undefined`.
- Teste "client reset ... Node rejection": causa = espera por polling + recursos vazados; fix determinístico = promise de 'close' registrada antes do handle(), write com erro síncrono, `autoDestroy: true`, cleanup em finally.
- `until()` só para estado do hub sem evento (remoção da conexão/room após o 'close', contagem de conexões durante o open assíncrono); a espera do handler da fila virou promise.
- Prova: `bun test test/websocket*.test.ts --rerun-each 30` com 4 busy loops: 1740 pass, 0 fail (58 testes x 30, 3 arquivos).

## Abertos / notas
- Nenhum pedido ao core pendente.
