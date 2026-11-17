# Fila de correções do core (próxima rodada)

> **Atualização 16/11:** a segunda rodada (Round 2 em `.handoff/core-fixes.md`) resolveu os itens 2, 4, 5 (opt-in `once`), 7 (documentado), 8, 9, 10 e 11. O item 3 não se reproduziu no Bun 1.4.0, e um teste de regressão foi adicionado.
> Relançar agora: **http-proxy** (`appendCookie`/`appendHeader`, `request.signal`), **websocket** (`app.matchRoute`, `upgrades.replaceBunWebSocket`) e **static** (`getQuery`/`getPath`, mixins com `once: true`, fatias de `Bun.file`).
> Pendente, novo: o url-parser lança `Error`, e não `ErrorLog`, para um param tipado inválido, e o core responde 500 em vez de 400.

Pela regra `feedback-auto-fix-reported-issues`, todo erro ou pedido de core reportado vira um workflow de correção. Os itens abaixo chegaram **enquanto o workflow `core-fixes` (wf_56260447-cdc) ainda rodava**. Dois workflows não podem editar o core ao mesmo tempo, por isso eles entram na **segunda rodada**, a ser lançada quando o `core-fixes` terminar.

Script: `.handoff/workflows/core-fixes.js`, com `args.goal` montado a partir desta lista. Antes de lançar, remova o que o `core-fixes` já tiver resolvido (ver `.handoff/core-fixes.md`).

## Reportados por @asterflow/static (`.handoff/plugin-static.md`)
1. **Resposta sem corpo e sem Content-Type padrão:** algo como `response.status(304).end()` ou `send()` sem corpo, sem Content-Type nem Content-Length em 304 e 204 (RFC 9110 §15.4.5). Hoje `serialize()` sempre coloca `text/plain` (`packages/response/src/controllers/Response.ts:261`). Com isso, o static remove o mixin `StaticResponse` e o `WeakSet`. O item 11 do core-fixes cobre parte disso: conferir.
2. **`ResponseStream.ready()`/`isLazyFile`** (`packages/response/src/controllers/ResponseStream.ts:116-119`): um `BunFile` fatiado com `.slice()` reporta `exists() === false`, e o adapter Node responde 500 com um ENOENT falso.
3. **Adapter Bun:** manter o Content-Length declarado quando o corpo é um `ReadableStream` de tamanho conhecido. Hoje ele sai como chunked.
4. **Request:** acessor `getQuery()`/`getSearch()` documentado. No Node, `getPathname()` devolve a query junto.
5. **`ClassRegistry`/`Plugin.mixin`:** remover mixins duplicados quando o mesmo plugin é usado duas vezes, por exemplo com dois prefixos.
6. **`app.use(plugin, config)`:** preservar os campos obrigatórios da config (ex.: `root`). Coincide com o item 10 do core-fixes: conferir.
7. **Corpo que tem o file descriptor:** liberar o descriptor ao terminar ou ao abortar, para permitir `sendfile` sem reabrir o arquivo pelo caminho (risco de TOCTOU).

## Reportado por @asterflow/http-proxy (escalado em 9/10/9, wf_838b18c6-8c5), **bloqueante**
8. **Vários `Set-Cookie` com o mesmo nome** (RFC 6265 §4.1, RFC 9110 §5.3): `AsterResponse` guarda cookies indexados só pelo nome (`Response.ts:153`, `context.cookies[name]`). Precisa de uma API aditiva para acrescentar headers repetidos sem colapsar, por exemplo `response.appendHeader('set-cookie', linha)`, ou cookies indexados por (nome, domínio, path). O @asterflow/cookie pediu o mesmo. Depois da correção, relançar o http-proxy (resume) para repassar todos os `Set-Cookie` e fechar dois pontos menores que ele mesmo deixou: `onRequest` normaliza o path em toda requisição antes de saber se algum proxy se aplica; e o `ProxyRouter` é montado só na primeira requisição, quando deveria ser montado uma vez por app no `beforeInitialize`.
9. Opcional, também do http-proxy: um `AbortSignal` por request para detectar quando o cliente desconecta.

## Reportado por @asterflow/websocket (escalado em 9/9/9, wf_37f65d48-ec3), **bloqueante**
10. **Busca pública de rota com parâmetros:** algo como `app.findRoute(method, pathname)` / `app.match()` que devolva `{ route, params, entry }`, ou já com o parser de URL aplicado. O `WebSocketRouter.ts` lê `app.reminist.find`, o formato do store, `url.ast.isDynamic` e faz cast do `setParser`, duplicando o `handleRequest`. O item 7 do core-fixes (`findRoute`) cobre parte disso: **conferir se devolve os params**; se não devolver, completar aqui. Depois, relançar o websocket (resume) para usar essa API.
11. **Adapter Bun:** `setBunWebSocket` precisa poder ser trocado entre um `listen()` e outro. Hoje aceita um único handler, e o plugin contorna com um `static #bunRegistered`.

## Rodada 3: reportados durante a rodada 2 (wf_86142648-b0a)
- **csrf (limpeza, wf_85f8ca7d-207):** limite de body por chamada, `request.getBody({ maxBytes })` ou `BodyLimit.with(request, n, fn)`, sem memorizar a falha causada pelo limite mais apertado. Hoje o csrf reduz `request.maxBodyBytes` temporariamente e depende de os adapters lerem esse valor de forma síncrona no início do `getBody()`.
- **cors (limpeza, wf_5100793e-5c6), repetido por jwt, openapi e auth:** o objeto `plugins` achatado dos handlers ainda mistura as configs de todos os plugins, e chaves iguais colidem. A rodada 1 manteve o achatamento por compatibilidade e acrescentou `instance.plugin()`. Decisão de design pendente: deixar de achatar (mudança incompatível, exige versão major), achatar só as chaves que não colidem, avisar no `listen()` quando houver colisão, ou permitir que cada plugin opte por não entrar no objeto achatado. Recomendação: **avisar na colisão** e permitir a opção por plugin (`Plugin.create({ name, flatten: false })`), sem quebrar quem já usa.
- **Teste instável a investigar:** `Bun getBody() with maxBodyBytes > getBodyStream is limited on Bun (raw body route)` estourou o timeout de 5s numa execução da suíte completa (durante a rodada 2, item 5/8 do Bun). Se ainda falhar quando a rodada 2 terminar, entra aqui.
- **static (limpeza, wf_079b6ff7-476):** `Plugin.config<T>(defaults)` deveria aceitar defaults tipados como `Omit<T, keyof Required>` quando combinado com `.requires<Required>()`. Hoje os plugins precisam escrever `DEFAULT_CONFIG as StaticConfig`.
- **Depois da rodada 2, limpeza do static:** quando o bug do `slice().exists()` for corrigido, voltar a ler com `Bun.file().slice()`. O código tem um `TODO(core round 2)` em `StaticServer.body()`. Conferir também se o Content-Length de stream no Bun (item 5 da rodada 2) resolve o chunked.
- **cookie + session (wf_8a3c68e3-f52):**
  - `response.locals` por resposta, para eliminar o `WeakMap` `CookieStore.#lines`;
  - API pública `replaceHeaderLine(old, next)` / `removeHeaderLine(entry)`, ou um `appendHeader` que devolva um identificador removível. Hoje o cookie altera direto o campo protegido `headerLines`;
  - `app.plugin(pluginInstance)` devolvendo o tipo de config do plugin em vez de `Record<string, unknown>`, para remover o cast `as CookieConfig` em `CookieState.for`;
  - dependência tipada entre plugins: `secrets` do session obrigatório só quando o cookiePlugin **não** estiver registrado;
  - mixins acessarem o contexto resolvido do plugin dono;
  - request com valores de header duplicados preservados (Fetch e Bun juntam vários `Cookie` com `, `) e `getHeaders()` em cache;
  - `setCookie(name, value, options?)` serializando os atributos no core, indexado por (nome, domínio, path);
  - exportar a conversão de issues de validação como classe estática (`ValidationIssues.from`).
- **csrf:** no adapter Fastify, conferir também o `Content-Length` declarado contra `request.maxBodyBytes` para bodies que o Fastify já parseou, como o caminho do Express faz.

## Abertos depois da rodada 2 (Bun 1.4.0)
- **Item 9 da rodada 2, `FileBody` (corpo que tem o fd):** adiado. **Dono: core-fixes rodada 3.** Quem pediu: static/compression. Hoje `FileHandle.createReadStream()` fecha o fd no fim e no abort. Dono: core (próxima rodada), a pedido do static/compression.
- **Item 5 da rodada 2, Content-Length de stream no Bun:** não reproduzido no Bun 1.4.0, com teste de regressão. Dono: compression/static, que devem reabrir com um caso concreto se ainda virem chunked.
- **url-parser lança `Error` comum (`E_*`) em vez de `ErrorLog`:** o core agora converte (`RouteMatch.toErrorLog`), só no parse de params. O correto seria corrigir no `@asterflow/url-parser`. Dono: mantenedor do url-parser. Há um teste-guarda em `test/core-runtime-round7.test.ts` que quebra se o formato mudar.
- **Handoff para o workflow do plugins/static (dono: workflow de limpeza do static, wf_079b6ff7-476 ou o próximo resume dele):** marcar os mixins com `once` (`Mixin.into(T, { once: true })` / `@Mixin.target(T, { once: true })`) para permitir usar o plugin com duas configs. Com `once`, um mixin recriado em `build()` com o mesmo `name` também é deduplicado. Também dá para voltar a usar `Bun.file().slice()` (`TODO(core round 2)` em `StaticServer.body()`), porque o `ready()` agora trata slices existentes, ausentes e fora do arquivo.
- **Fix round 5 (16/11):** ainda aberto. Teste de fechamento: registrar o static duas vezes, com configs diferentes, e verificar que o mixin é aplicado uma vez. Adicionar quando o workflow do static adotar `once: true`.
- **websocket:** usar `app.matchRoute()`, ou, dentro de hooks `onRequest`/`onResponse`, o novo `match` dos args, que evita reparsear. `params` lança `ErrorLog` para valores inválidos, e `RouteMatch.pathname` vem sem a query (o valor cru está em `target`).

## Rodada 4: reportados durante a rodada 3 (wf_a2ee5b6d-ae6)
- **Evidência contraditória sobre o Content-Length de stream no Bun.** A 2ª limpeza do static (wf_0d387127-495) diz que o `Bun.serve` ainda descarta o `Content-Length` e envia chunked; o teste com servidor real do static registra isso. A rodada 2 do core diz "não reproduzido no Bun 1.4.0", com um teste de regressão que usa socket cru. **Ação:** rodar o teste com servidor real do static e o teste de regressão do core lado a lado e achar a diferença (tipo do body: `ReadableStream` vindo de um fd ou `Bun.file().stream()`? HEAD? Range 206?). Corrigir o adapter Bun no caso concreto, ou documentar como limitação do Bun.

- **http-proxy (wf_ad4c6f1c-149), opcional:**
  - um espaço de estado por app e por plugin, compartilhado entre os hooks (`beforeInitialize` → `onRequest`), para os plugins não precisarem de um `WeakMap` de módulo indexado pelo objeto de contexto;
  - expor no `AsterRequest` o protocolo e o host do cliente, respeitando a configuração de trust-proxy, para que o `ClientConnection` do plugin possa ser removido (o csrf pediu o mesmo: a origem efetiva).
- **websocket (wf_807e3c6a-df7, escalado em 10/9/9; só pontos menores):**
  - core exportar `ErrorLog` (ou um `RouteMatch.tryParams()` que devolva `{ ok, params } | { ok: false, error }`). Hoje o plugin detecta o erro de parse pela forma do objeto, em `WebSocketRouter.isParseError`;
  - `RouteMatch` genérico sobre os params, para eliminar o cast `route.match.url as WebSocketRequest['url']`;
  - Depois disso, relançar o websocket (resume) para remover o duck typing, tornar `isParseError` privado (hoje é estático público, sem necessidade) e tirar o cast `request as WebSocketRequest` no `WebSocketHandshake` (uma política de origem em forma de função pode receber `undefined`, mas o tipo diz que o request sempre existe).
- **Teste instável:** `test/websocket.test.ts` > "a client reset while the Node rejection is written destroys the socket without throwing" estourou o tempo limite de 5s na suíte completa durante a retomada do http-proxy. O teste é do workflow do websocket (wf_807e3c6a-df7, em andamento). Se ainda falhar quando ele terminar, abrir uma correção no plugin websocket.

## Testes falhando na suíte completa durante o core-fixes (provável estado intermediário)
- `maxBodyBytes > BodyLimit helpers and request body state` (item 8 do core-fixes)
- `fastify adapter > converts the missing-handler response to a Web Response` (item 12 do core-fixes)
Conferir quando o core-fixes terminar; o que ainda falhar entra nesta rodada.

## Teste falhando que precisa ser investigado
- ~~`AsterRequest > delegates to the base implementation and extends`~~: **resolvido.** Na execução seguinte (complemento do jwt), a suíte completa passou com 1319 testes e 0 falhas. Era um estado intermediário do core-fixes.

## Depois das rodadas de core: workflows de limpeza nos plugins
- **cors e session:** remover os mixins em `Adapter.dispatch` usando o hook de resposta final.
- **compression:** usar `order: 'last'`.
- **static:** remover o mixin `StaticResponse`.
- **Todos:** remover os casts `request as AsterRequest` e os `WeakMap` por request (usar `request.locals`).
- **auth:** migrar para as APIs novas do jwt. O jwt chegou a 10 (wf_e86b6e3a-fe5); a migração está **em andamento** (wf_c3acc97f-444).

- **Item 7 (dedupe de mixin), aberto até o static adotar `once: true`.** Dono: workflow de limpeza do plugins/static. Fechar com um teste que registre o plugin static duas vezes (duas configs) e confira que há um único mixin aplicado. (fix round 3, 16/11; fix round 4: segue aberto de propósito. O opt-in é necessário porque `test/helmet.test.ts` espera conflito ao registrar o plugin duas vezes. Conferir depois que o workflow do static terminar.)

## Depois da rodada 3 (16/11)
Fechados na rodada 3, detalhes em `core-fixes.md`:
- `response.locals` e `HeaderLine`;
- `requires().config()` sem cast, `app.plugin(instance)` e `PluginRegistry`;
- aviso de colisão e `flatten: false`;
- `Mixin.context`;
- `getHeaderAll` e `getRawHeaders`;
- `getBody({ maxBytes })` e `BodyLimit.with`;
- `setCookie` com options;
- `ValidationIssues.from`;
- o teste do Bun, que está estável.

Ainda abertos:
- **Cache de `getHeaders()`:** existe opt-in (`AsterRequest.cacheHeaders = true`) e `getRawHeaders()`/`getHeaderAll()` já têm cache. Ligar por padrão espera o cors: **pedido ao workflow do cors** relaxar `test/cors-policy.test.ts:321` (que exige duas leituras da base); depois o core troca o padrão para `true`.
- **Fastify estrutural sem `raw`:** o `maxBodyBytes` global não confere o `Content-Length` de corpos já parseados. **Pedido ao workflow do csrf** ajustar a fixture de `test/csrf.test.ts:841` (espera `'ok'` com `content-length: 5000` no Fastify); depois o core liga a checagem em `createFastifyRequest`.
- **Fix round 5 (16/11):** os dois itens acima seguem bloqueados pelos testes do cors e do csrf; nada mudou no core. O item 10 (flaky do Bun) está fechado, com 20/20 execuções passando.
- **FileBody (item 9), adiado. Dono: core.** API planejada: `response.file(handle: FileHandle | number, { size, contentType? })`, que cria um `FileBody` com `fd`, `size` e `close()` idempotente, fechado no `finish`/`close` do `ServerResponse` (node, express, fastify) e no fim/cancel do stream no Bun. Passos de investigação: (1) checar se `new Response(Bun.file(fd))` faz sendfile e se o Bun fecha o fd sozinho ou se dá para fechar depois do envio (`Bun.file(fd)` com fd fechado antes do fim do envio); (2) checar se o Bun.serve aceita `Bun.file` com `Range` sem reabrir; (3) no Node, `fs.createReadStream(null, { fd, autoClose: true })` e confirmar o fechamento no abort; (4) testes de vazamento de fd (`/proc/self/fd`) nos 4 adapters. Os plugins static e compression dependem dela.
- **Dependência opcional tipada:** checada em runtime (`optionalDependency`); no tipo, as chaves de `requiresWhenAbsent` estão restritas às chaves opcionais do contexto. Tornar a chave obrigatória conforme a presença de outro plugin continua inviável sem o app rastrear os plugins registrados.
- **Migrações nos plugins, com dono em cada workflow de limpeza:**
  - cookie: usar `addHeaderLine` em vez de `headerLines`, `response.locals` em vez do `WeakMap`, `PluginRegistry` em vez do cast `as CookieConfig`, e `ValidationIssues.from`;
  - session: `optionalDependency(cookiePlugin, { requiresWhenAbsent: ['secrets'] })`;
  - csrf: `getBody({ maxBytes })`;
  - static: `.requires<R>().config<T>(defaults)`;
  - cors, jwt, openapi e auth: `flatten: false` se quiserem sair do objeto achatado.

## Depois do fix round 2 da rodada 3

- **Cache de `getHeaders()` por padrão:** espera o cors relaxar `test/cors-policy.test.ts:321`. Até lá, use opt-in por app (subclasse ou mixin de `AsterRequest` com `static cacheHeaders = true` via `this.classes`).
- **Fastify estrutural (sem `raw`):** aplicar o `Content-Length` contra `maxBodyBytes` depois que o csrf ajustar `test/csrf.test.ts` (fixture com `content-length: 5000`).
- ~~**FileBody (item 9)**~~ **feito no fix round 3** (`FileBody.open`/`fromHandle` em `@asterflow/response`). Static e compression podem migrar para `response.stream(await FileBody.open(path, range), { length })`. Sendfile no Bun continua só por path (`Bun.file(body.path)`).
- **Corpo parseado como objeto sem Content-Length:** `getBody({ maxBytes })` não confere o tamanho (está fixado em `test/core-runtime-round11.test.ts`). Melhoria possível: os adapters exporem `rawBody` quando o framework guardar.

## Depois do fix round 3 da rodada 3

- `RequestAbstract.getBody({ limit })` é opcional e explícito, e `BodyTooLargeError.perCall` já existe. O csrf pode distinguir 413 por chamada de 413 global.
- Ainda bloqueados por plugins: o cache de `getHeaders()` por padrão (cors, `test/cors-policy.test.ts:321`, revalidado nesta rodada) e o Fastify estrutural (csrf, `test/csrf.test.ts:841`).

## Depois do fix round 4 da rodada 3

- FileBody: `close()` espera a liberação real do fd, faixa inválida dá `RangeError` (o static pode mapear para 416) e há testes nos adapters reais. Pendência opcional: o próprio response fechar um FileBody órfão (hoje isso fica a cargo de quem chama, via `try/finally`, como está documentado).
- O teste do Bun `getBodyStream is limited` passou 40/40 e tem timeout por request. Se voltar a falhar, a mensagem `request failed: TimeoutError` aponta o travamento do upload.
- Ainda bloqueados por plugins: o cache de `getHeaders()` por padrão (cors, `test/cors-policy.test.ts:321`) e o Fastify estrutural (csrf, `test/csrf.test.ts:841`).

## Depois da rodada 4 (16/11)
Fechados: cache de `getHeaders()` por padrão, `Content-Length` no Fastify estrutural, `ErrorLog` exportado, `RouteMatch.tryParams()` e params genéricos. O websocket já pode remover `isParseError` e o cast de `url`.

~~Ainda abertos (dono: core)~~ (superado pela rodada 5; lista autoritativa em "Abertos depois da rodada 5"):
- **Item 1:** a causa raiz do flaky do Bun não foi provada. Se voltar a falhar, testar `BodyLimit.drainCap = 1 << 20` com `Connection: close` no adapter Bun.
- **Item 2:** confirmar as funções sem cobertura por lcov (o bunfig fixa o reporter em `text`). `FileBody.whenClosed`.
- **Item 4:** testes de per-call em chunked e concorrentes nos 4 adapters, HeaderLine depois do flush, precedência do setCookie com 3 e 2 argumentos, test-d de `instance.plugin`, chaves de `optionalDependency` e `Mixin.context` com subclasse e `upgrade()`.
- **Item 5:** `response.file(body)` fechando um FileBody órfão, e a verificação de `Bun.file(fd)` com sendfile.
- **Item 7:** hipótese: o static manda um AsyncIterable com fd e `length`. O Bun.serve envia chunked para `ReadableStream` sem tamanho conhecido. Rodar `test/static.test.ts` ao lado do teste de regressão de socket cru.
- **Item 8:** estado por app e por plugin (`args.state`) e `request.getOrigin()` com `trustProxy`.

Dono: websocket. `test/websocket-node-drain.test.ts` ("a paused client makes send() queue") falha também sem as mudanças do core (conferido com `git stash`). O flaky de reset na rejeição do Node não foi investigado.

## Depois da rodada 4 (fix round 1)
- ~~Pendentes~~ (superado pela rodada 5, ver abaixo): drain por app (opção de AsterFlowOptions/Adapter resolvida via `this.classes`); cobertura de funções com lcov (`bun --config=<bunfig temporário>`), cobrir `FileBody.whenClosed` e bisectar `ValidationIssues`; item 4 inteiro (per-call sem poisoning nos 4 adapters/chunked, HeaderLine após flush + CR/LF, precedência do setCookie, `instance.plugin` tipado + test-d, optionalDependency, Mixin.context); item 5 (`response.file()` dono do fd, close no Bun); item 7 (rodar o teste do static e o raw-socket da round2 lado a lado: fd stream/HEAD/206); item 8 (estado por plugin no HookArgs e `getOrigin()` ciente de trust-proxy); test-d de `RouteMatch<Entry, Params>`/`tryParams()`; flaky do websocket (isolado e com `--rerun-each`).

## Depois da rodada 4 (fix round 2)
- ~~Pendentes~~ (superado pela rodada 5, ver abaixo): item 4 (verificação por adapter e test-d), item 5 (`response.file(FileBody)` com teste de EBADF e experimento com `Bun.file(fd)`), item 7 (testes de static e de socket cru lado a lado: fd stream, HEAD, 206), item 8 (estado por plugin e por app em HookArgs; `getOrigin` já entregue), flaky do websocket (rodar com `--rerun-each 20` isolado e na suíte inteira; atribuir), `BodyLimit.drainCap`/`drainTimeoutMs` por app via `this.classes`.
- Pista para o flaky do websocket: o `close()` gracioso do Bun pode não resolver. Teste se `close({ graceMs })` o elimina.

## Depois da rodada 4 (fix round 3)
Fechados: item 1 (padrão de 5000 ms no Bun e `stop(true)` limitado), item 4 (testes por adapter e test-d), item 5 (`response.file(FileBody)` e experimento com `Bun.file(fd)`), item 7 (caso concreto: stream com mais de um pull vira chunked no Bun, documentado como limitação), item 8 (`PluginState`/`args.state`) e drenagem por app (`Request.drainCap`/`drainTimeoutMs`).
- **Item 2, residual aceito:** `BodyLimit`, `DisconnectSignal` e `ValidationIssues` ficam com FNF−FNH = 1. A função faltante é o construtor de classes só com estáticos, que nunca são instanciadas. Está provado por experimento em `core-fixes.md`. Fechar só se o projeto quiser instanciá-las nos testes.
- **Websocket (dono: websocket):** o flaky de reset na rejeição do Node não reproduziu (20/20 isolado, `--rerun-each 5` nos arquivos de websocket, 3 suítes completas). Se voltar, capture o tempo do `afterEach` (`close()`) antes de culpar o plugin.
- **Migrações sugeridas aos plugins:** static usar `response.file(await FileBody.open(path, range))` (fd fechado também na troca de corpo); http-proxy e csrf usar `args.state` em vez de `WeakMap` de módulo; static atualizar o comentário de `test/static.test.ts:714` (o chunked vem de o stream precisar de mais de um pull, não do core).
- **Mudança de comportamento a avisar ao cookie e ao session:** `setCookie(name, value)` depois de `setCookie(name, value, options)` sem `path`/`domain` agora substitui a linha (antes saíam dois `Set-Cookie`).

## Depois da rodada 4 (fix round 4)
Fechados: item 2 (todas as classes das rodadas 2 e 3 com FNF = FNH), `FileBody.whenClosed`, `PluginState` tipado (`Plugin.state<S>()`) e `graceMs` nos adapters Node.
- **Revertido / aviso ao cookie e ao session:** `setCookie(name, value)` voltou ao comportamento antigo (duas linhas depois da forma com options). Quem quer substituir usa `replaceCookie(name, value)`. O aviso de mudança de comportamento da fix round 3 **não vale mais**.
- **Mudança de padrão no Bun:** `close()` força o fechamento depois de 3000 ms (antes esperava sem limite). Plugins com SSE ou WebSocket devem fechar em `beforeClose` ou passar `graceMs: Infinity`.
- **Item 1, residual:** o `stop(false)` pendente não reproduz fora do `bun:test`, nem com `Bun.serve` puro nem pelo adapter, nos dois casos sob carga. Se voltar, logar `server.pendingRequests`/`pendingWebSockets` no momento do timeout.
- Guarda: `test/core-runtime-round18.test.ts` exige `close()` padrão < 1000 ms depois de um 413 com corpo cancelado no Bun (drainCap 0 e 1024). Se falhar após um upgrade do Bun, o hang voltou.
- **Websocket (dono: websocket), flaky "a client reset while the Node rejection is written":** condições tentadas, sem falha: isolado `--rerun-each 20` (fix 3), `test/websocket*` `--rerun-each 5` (fix 3), 4 suítes completas (fix 3 e 4), e sob carga (4 loops `while :`) `-t` com `--rerun-each 30` mais o arquivo inteiro com `--rerun-each 3` (147/147). Sem reprodução, o core não pode ser apontado. O `close()` do Bun agora tem limite (3 s + 1 s), o que descarta um travamento do teardown. Próximo experimento para o workflow do websocket: rodar a suíte completa sob carga com um log de tempo em volta do `socket.destroy()` e da escrita da rejeição no plugin, e registrar qual `await` passa de 5 s.
- **Static:** a limitação do Bun pelo adapter está fixada em `core-runtime-round17` (200 e 206 chunked, HEAD com `Content-Length`). Atualizar o comentário de `test/static.test.ts`.

## Depois da rodada 5
Fechados: drain e `trustProxy` por app via `AsterFlowOptions` (`body`, `trustProxy`).
- **Fechado (fix round 1):** `state` obrigatório nas tuplas de lifecycle via `StateLifecycleHook` (overload de compat com 3 args). Drain do app vale em `getBody()` e nos 4 adapters; precedência app > static. `getOrigin()` usa o protocolo do socket (TLS direto) e parser RFC 7239 com quoted-string e lista de permissão de host.
- ~~**Adiado (decisão de API):**~~ (fechado na fix round 3, ver abaixo) `getBody({ maxBytes })` sem `maxBodyBytes` global ainda memoiza a rejeição de corpo chunked (bytes consumidos, sem teto para bufferizar). Caminho possível: um teto padrão de `maxBodyBytes`.
- **Sugestão aos plugins http-proxy e csrf:** trocar `getOrigin({ trustProxy })` fixo pela opção do app (`new AsterFlow({ trustProxy })`), mantendo a opção do plugin como override.
- **Adiados:** item 2 (lcov de funções, residual aceito: construtores de classes só com statics), item 5 (FileBody/`response.file()`: fora do escopo pequeno da rodada 5), item 7 (Content-Length de stream no Bun: limitação do `Bun.serve`, fixada em round17).
- **Sugestão aos plugins http-proxy/csrf:** `getOrigin()` agora já dá `https://` num servidor TLS direto e rejeita hosts fora da lista de permissão; o `ClientConnection` do http-proxy pode ser trocado por `request.getOrigin()`.

### Abertos depois da rodada 5 (lista autoritativa)
Os blocos "Pendentes" anteriores estão superados; ficam abertos só:
- **Item 5:** `FileBody`/`response.file()` (fora do escopo da rodada 5).
- **Item 7:** Content-Length de stream no Bun (limitação do `Bun.serve`, fixada em round17).
- **Item 2:** cobertura de funções no lcov (residual aceito: construtores de classes só com statics).
- ~~**Teto padrão para `getBody({ maxBytes })`**~~ **fechado (fix round 3 da rodada 5):** `AsterFlowOptions.body.maxBufferBytes` → `Adapter.maxBufferBytes` → `request.maxBufferBytes` no `dispatch`; sem `maxBodyBytes`, a leitura bufferiza até esse teto e `maxBytes` é pós-checagem (não memoiza). Sem nenhum teto, um `getBody()` seguinte rejeita com `BodyConsumedError` (subclasse de `BodyTooLargeError`, `consumed: true`), não mais com o 413 `perCall` repetido. **Aviso ao csrf:** definir `maxBodyBytes` ou `body.maxBufferBytes` no app (registrado aqui; o workflow do csrf lê esta fila). **Decisão (fix round 4 da rodada 5):** sem teto padrão por ora (mudaria comportamento); csrf e http-proxy devem exigir ou recomendar `body.maxBufferBytes` (ou `maxBodyBytes`), documentado no README do request. Teto padrão de 1 MiB para `maxBufferBytes` fica como candidato para a próxima major.

## Pendências do fix round 5 da rodada 5
- Aviso único de logger quando `getBody({ maxBytes })` roda sem nenhum teto: requer expor o logger do `Adapter` ao request (ex.: `request.logger`); fazer junto do teto padrão 1 MiB de `maxBufferBytes` (próxima major).
- `scripts/verify-packages.ts`: adicionar `--only core,adapter,request,response,plugin,router` para sinal limpo do workflow core (fora dos caminhos permitidos do workflow core).
- Teste instável visto uma vez num `bun test test` completo: não reproduzido em 13 execuções; anotar o nome se reaparecer.
