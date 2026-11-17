# Handoff: desenvolvimento de plugins do AsterFlow

## ✅ ESTADO FINAL (17/11/2026), consolidado por decisão do usuário

**Todos os 13 plugins pedidos estão em 10/10/10, com 100% de cobertura de linhas:** cors, helmet, cookie, openapi, jwt, auth, rate-limit, session, csrf, compression, static, http-proxy e websocket. O core recebeu o core-runtime e 5 rodadas de correções. A 1ª e a 2ª rodadas de correções do core terminaram resolvidas. A 3ª, a 4ª e a 5ª terminaram em 8/7/6, 9/9/9 e 9/9/9, restando só pontos menores novos a cada revisão.

**Decisão do usuário (17/11):** encerrar as rodadas automáticas do core em 9/9/9 (regra do ai-memory: 3 rodadas sem convergir → escalar). Não lançar novas rodadas sem pedido explícito.

**Verificação final:**
- `bun run typecheck`: limpo;
- `bun test test`: 1741 pass, 0 fail;
- `test:types`: 227 pass;
- eslint limpo em `core/src`, `packages/*/src` e `plugins/*/src`.

**Problemas encontrados e corrigidos na verificação final:**
- `scripts/verify-packages.ts` só ignorava o falso positivo `false-export-default` do attw para fs e multipart. Agora ignora para todo pacote em `plugins/`.
- O `@asterflow/static` emitia `import(".")` no `.d.ts`, que não resolve em node16. Corrigido importando os tipos explicitamente.

**Adiados (pendentes, com o motivo em `core-fixes.md` e em `core-fixes-queue.md`):**
- **`FileBody`/`response.file()`:** um corpo que controla o file descriptor;
- **Content-Length de stream no Bun:** contradição entre o teste do static e o da rodada 2 do core;
- **cobertura de funções:** investigação via lcov. A exigência do usuário é de linhas;
- **pontos menores da revisão da rodada 5:** parágrafo do README da Request, `verify-packages` com modo "só core", `getBody({ maxBytes })` sem limite global consome o stream (documentado), e rastreio do teste instável da rodada 5;
- **url-parser (pacote externo):** query no template, segmento opcional, bug do enum, e o lançamento de `Error` em vez de `ErrorLog` (o core converte).

---

Pausado em **2026-11-16** a pedido do usuário (desligamento). Todos os workflows foram parados com `TaskStop`. O código produzido está no disco, sem commit.

**Linha de base quando paramos:** `bun run typecheck` limpo · `bun test test` = **866 pass, 0 fail**.

## Regras do trabalho (ai-memory)

Cada plugin segue a regra de implementação `profile/workflow/implementation-rule.md`:

1. **Pesquisa e análise:** código e especificações, antes de implementar qualquer coisa.
2. **Implementação.**
3. **Revisão:** 3 revisores dão nota de 0 a 10, justificada com arquivo e linha. As lentes são `correctness-security`, `architecture-dx` e `tests`.
4. **Iteração:** corrigir e revisar até as três notas serem 10. Escalar ao usuário se o mesmo bloqueio se repetir por 3 rodadas, ou depois de 6 rodadas.
5. **Testes extensivos:** **100% de cobertura de linhas** em `plugins/<nome>/src`, typecheck, eslint, tstyche e a suíte completa.

Limites:
- No máximo **3 subagentes simultâneos por workflow**. Vários workflows podem rodar em paralelo, a pedido do usuário.
- Cada workflow de plugin só edita `plugins/<nome>/**`, `test/<nome>*.test.ts` e `test-d/<nome>.test-d.ts`.
- Agentes nunca rodam `bun install`: os pacotes já foram criados e instalados como workspaces.
- Mudanças de core só acontecem no workflow `core-runtime`.

Preferências do usuário que valem para o código:
- API pública baseada em **classes**, sem funções soltas exportadas.
- Identificadores em inglês; comentários em pt-BR.
- Commits **nunca** levam co-author do Claude.

## Estado de cada item

| Item | Arquivo | Fase em que parou | Notas da última revisão (correctness / arch / tests) |
|---|---|---|---|
| core-runtime (streaming, upgrade, `close()`, `onSend`, `getIp`) | [core-runtime.md](core-runtime.md) | `fix:r1` **em andamento**, interrompido | r1: 7 / 7 / 7 |
| @asterflow/cookie | [plugin-cookie.md](plugin-cookie.md) | `fix:r4` concluído; falta a revisão r5 | r4: 9 / 9 / 9 |
| @asterflow/cors | [plugin-cors.md](plugin-cors.md) | `fix:r4` concluído; falta a revisão r5 | r4: 10 / 9 / 9 |
| @asterflow/rate-limit | [plugin-rate-limit.md](plugin-rate-limit.md) | revisão r3 interrompida; `fix:r2` concluído | r2: 7 / 8 / 8 |
| @asterflow/openapi | [plugin-openapi.md](plugin-openapi.md) | `fix:r2` **em andamento**, interrompido | r2: 8 / 8 / 9 |
| @asterflow/helmet | [plugin-helmet.md](plugin-helmet.md) | `fix:r4` concluído; revisão r5 interrompida | r4: 9 / 9 / 9 |
| @asterflow/jwt | [plugin-jwt.md](plugin-jwt.md) | `fix:r1` concluído; revisão r2 interrompida | r1: 8 / 7 / 8 |
| @asterflow/auth | [queue.md](queue.md) | **não iniciado** (esperava o cookie) | — |
| compression, static, http-proxy, websocket | [queue.md](queue.md) | **não iniciados** (esperam o core-runtime) | — |
| session, csrf | [queue.md](queue.md) | **não iniciados** (esperam o cookie) | — |

⚠️ **Arquivos possivelmente pela metade.** `core-runtime fix:r1` (em `core/` e `packages/`) e `openapi fix:r2` (em `plugins/openapi`) foram interrompidos durante a edição. A suíte passou depois da parada, mas a próxima rodada de revisão precisa conferir esses arquivos.

## Como retomar (próxima sessão)

O `resumeFromRunId` só funciona na mesma sessão, então cada workflow precisa ser **relançado**. Os scripts estão em [`workflows/`](workflows/). Ordem sugerida:

1. **Relançar o core-runtime** a partir da revisão. Ponto de partida: os problemas da rodada r1 em `core-runtime.md`. Use `workflows/core-runtime.js` com a fase de implementação trocada por "continuar o código atual" (a pesquisa já está registrada no `.md`).
2. **Relançar cookie, cors, rate-limit, openapi, helmet e jwt** com `workflows/plugin-generic.js`, um workflow por plugin. Instrução no `brief`: "o código já existe; comece pela revisão; os problemas pendentes estão em `.handoff/plugin-<nome>.md`". Para isso, adapte o script para **pular as fases Research e Implement** quando `args.resume === true`.
3. **Quando o cookie chegar a 10:** iniciar `auth`, `session` e `csrf` (briefs em `queue.md`).
4. **Quando o core-runtime chegar a 10:** iniciar `compression`, `static`, `http-proxy` e `websocket` (briefs em `queue.md`).
5. **Quando jwt e auth terminarem:** refatorar o `auth` para usar o `@asterflow/jwt` e remover a criptografia duplicada (decisão já tomada com o usuário).
6. **Consolidar os pedidos de core** que os plugins acumularam (seções "Pedidos de mudança no core" em cada `.md`). Os mais repetidos:
   - **Corpo nulo:** `serialize()` deve enviar corpo nulo em 204/205/304 e em HEAD.
   - **`app.findRoute(method, path)` público:** o cors hoje lê `app.reminist` diretamente.
   - **Contexto de plugin por nome:** guardar como `plugins[plugin.name]` (hoje é achatado com `Object.assign`, e chaves colidem).
   - **Tipagem de `plugins`** nos argumentos do handler.
   - **`setCookie` com opções e várias linhas `Set-Cookie`** no core.
   - **Merge profundo de config** em `Plugin.build()`.
   - **Rota `'all'`** casar com qualquer verbo.
   - **503** em `ERROR_LABELS` e `serviceUnavailable()`.

## Arquivos

- `core-runtime.md` e `plugin-*.md`: design da pesquisa, último relatório, pedidos de core e **todos os problemas da última rodada de revisão**, com arquivo, linha e correção.
- `queue.md`: briefs completos dos itens ainda não iniciados.
- `workflows/plugin-generic.js`: o script genérico, parametrizado por `args = { repo, name, brief, extraPaths? }`.
- `workflows/core-runtime.js` e `workflows/plugins-dev.js`: os scripts originais.
- Journals completos da sessão (resultados de cada agente): `~/.claude/projects/-home-ashu-Documents-AsterFlow/703f245e-4d2a-4014-b1ba-abf1914cd8d1/subagents/workflows/<runId>/journal.jsonl`. Runs: plugins-dev `wf_1af13c25-21f`, helmet `wf_822ceb93-5a8`, jwt `wf_85efe9a3-e57`, core-runtime `wf_091da584-e50`, pesquisa de plugins `wf_ed60e3f6-178`.

## Contexto de pesquisa

- Roadmap priorizado (pesquisa de 5 agentes mais o crítico): run `wf_ed60e3f6-178`. Os bloqueios de core que ela apontou estão sendo resolvidos no core-runtime.
- Downloads semanais no npm (16/11/2026) que justificaram a lista: cors 125M · express-rate-limit 98M · jsonwebtoken 82M · compression 61M · multer 31M · http-proxy-middleware 29M · helmet 23M · morgan 18M · cookie-parser 15,7M · express-session 6M · @fastify/websocket 4M.
