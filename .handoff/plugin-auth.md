## STATUS: DONE (score 10/10/10, 100% lines)

- Data: 2026-11-16 (fase EXTENSIVE TESTING do FOLLOW-UP 2 — consumo de JWTError.applyHeaders / challenge:false|[] / AuthChallenge.parse).
- bun test --coverage test/auth*.test.ts: 46 pass / 0 fail. tstyche test-d/auth.test-d.ts: 8/8 (26 asserções). eslint escopado: limpo. typecheck (filtrado): 0 erros.
- Cobertura % Lines: 100.00 em todos os arquivos de plugins/auth/src (% Funcs: AuthResult 85.71, AuthStrategy 66.67 — artefato do Bun em overloads; linhas 100%).
- Suite completa `bun test test`: 1429 pass / 0 fail.
- coreRequests restantes (jwt, opcionais): (1) `applyHeaders`/`toResponse` aceitar `retryAfter: false`; (2) `publicCode` aceitar string
  (JWTPublicCode não tem UNAVAILABLE). Com ambos, AuthError.toResponse delega tudo a `JWTError.toResponse` e somem o
  `send(errorBody(...))` manual e a restauração de Retry-After.

---
## FOLLOW-UP 2 (consumo das APIs novas do jwt) — STATUS: FIX round 2 aplicado (aguardando review)

- Round 2: remoção do Retry-After (retryAfter inválido) restrita ao 503 — Retry-After prévio (ex.: rate-limit) é preservado
  em 401/400/403 (teste novo). Teste novo fixa o fallback do jwt (AuthChallenge.isSafe) para desafio custom com CR/LF;
  realm com controles já é sanitizado por AuthChallenge.build (teste existente), então não houve validação nova na config
  (mudaria a API pública). Testes 45/45.


- Data: 2026-11-16. coreRequests (a) `challenge: false|[]`, (b) `JWTError.applyHeaders`, (c) `AuthChallenge.parse` — CONSUMIDOS.
  1. AuthTokenSource.authorization: todo esquema (Bearer incluso) usa `AuthChallenge.parse` (ASCII-only case fold, TAB, MAX_LENGTH 8192);
     JWTError vira AuthError INVALID_REQUEST com `cause`; esquema inválido -> TypeError na construção (`parse(scheme, undefined)`).
     Removidos `lower`, check TOKEN local e helper `bearer()`.
  2. AuthError.toResponse: Cache-Control no-store + `new JWTError(..., JWT_CODES[code]).applyHeaders(response, { realm, scopes, retryAfter, challenge })`
     + um único `send(errorBody(...))`. `challenges()` só produz a lista por estratégia (401: todas; 400/403: `this.strategy`; senão `false`);
     401 sem estratégias passa `[BearerToken.challenge({ realm })]` explícito (sem error=). O switch por status agora é do jwt.
- Testes: 43/43 (+2: tabela exata de toResponse por status; cause JWTError em esquema não-Bearer; + casos Api-Key lowercase,
  lista por vírgula, >8192, U+212A). tstyche 8/8; eslint e typecheck filtrado limpos. Cobertura 100.00 % Lines em plugins/auth/src.
- coreRequest restante (jwt, opcional): `applyHeaders` aceitar `retryAfter: false` (sem Retry-After). Workaround: auth remove o header
  após applyHeaders quando `retryAfter` não é delay-seconds válido (no 503 restaura um Retry-After prévio, ex.: rate-limit).
- coreRequest (jwt): `JWTErrorResponseOptions.publicCode` aceitar `string` (ou genérico) — JWTPublicCode não tem `UNAVAILABLE`.
  Quando ambos entrarem, AuthError.toResponse vira `new JWTError(...).toResponse(response, { realm, scopes, retryAfter: validDelay ? retryAfter : false, challenge, publicCode, message })`
  e some o `send(errorBody(...))` manual e a restauração de Retry-After.

---
## STATUS: DONE (score 10/10/10, 100% lines) — SUPERSEDED: coreRequests (a)-(c) abaixo foram consumidos no FOLLOW-UP 2

- Data: 2026-11-16 (fase EXTENSIVE TESTING do follow-up jwt).
- bun test test/auth*.test.ts: 41 pass / 0 fail. tstyche: 8/8. eslint escopado: limpo. typecheck: 0 erros.
- Cobertura % Lines: 100.00 em todos os arquivos de plugins/auth/src (% Funcs: AuthResult 85.71, AuthStrategy 66.67 — artefato do Bun em overloads/arrow fns).
- Suite completa `bun test test`: 1382 pass / 1 fail (fastify adapter "converts the missing-handler response to a Web Response" — fora do escopo do auth).
- coreRequests restantes (jwt): (a) JWTError.toResponse aceitar `challenge: false`/[]; (b) helper só de headers/status
  (ex.: JWTError.applyHeaders) para o auth delegar sem reescrever o corpo nem o switch multi-estratégia de desafios;
  (c) opcional: AuthChallenge.parse(scheme, value) genérico.

---
## FOLLOW-UP (jwt APIs) — STATUS: FIX round 2 aplicado (aguardando review)

- Data: 2026-11-16. Migração para as APIs públicas de @asterflow/jwt:
  1. AuthTokenSource.authorization: B64TOKEN removido; `Bearer` usa BearerToken.fromAuthorization (JWTError -> AuthError INVALID_REQUEST, cause = JWTError original);
     outros esquemas: prefixo + AuthChallenge.TOKEN68; esquema validado com AuthChallenge.TOKEN (TypeError se inválido).
  2. AuthError: STATUS derivado de JWTError.STATUS via JWT_CODES; MESSAGES reusa JWTError.MESSAGES.
     toResponse (round 2): escrita única — status, Cache-Control no-store, WWW-Authenticate só se houver desafio
     (nunca remove header pré-existente), Retry-After no 503, um único send(errorBody). Não chama mais JWTError.toResponse
     (evitava corpo duplo, JWTError descartável e removeHeader). challenges() devolve string[] (vazio = sem desafio);
     401 sem estratégias usa BearerToken.challenge({ realm }) do jwt.
  3. AuthStrategy.challenge = AuthChallenge.build; AuthStrategy.quote removido.
- Testes: 40/40 (round 2 +2: cause JWTError preservado; WWW-Authenticate prévio mantido em 403 sem desafio). tstyche 8/8; eslint e typecheck filtrado limpos.
- Cobertura: 100.00 % Lines em todos os arquivos de plugins/auth/src. % Funcs: AuthStrategy.ts 66.67, AuthResult.ts 85.71 (artefato do Bun; não exigido).
- coreRequests para jwt: (a) JWTError.toResponse aceitar `challenge: false`/[] = sem WWW-Authenticate; (b) override de corpo ou
  helper só de headers/status (ex.: JWTError.applyHeaders(response, opts)) para o auth delegar sem reescrever o corpo;
  (c) opcional: parser de Authorization genérico por esquema (AuthChallenge.parse(scheme, value)).

---
# HISTÓRICO (desatualizado; mantido só como registro — números/menções a `quote` não valem mais)

## STATUS: DONE (score 10/10/10, 100% lines)

- Data: 2026-11-16
- Cobertura (`bun test --coverage test/auth*.test.ts`): todos os 13 arquivos em plugins/auth/src com 100.00 % Lines.
  % Funcs abaixo de 100 só por artefato do Bun: AuthResult.ts 85.71, AuthStrategy.ts 75.00 (ver histórico abaixo).
- Testes auth: 36/36 (test/auth.test.ts + test/auth-register.test.ts); tstyche test-d/auth.test-d.ts 8/8; eslint escopado e typecheck filtrado limpos.
- Suíte completa `bun test test`: 1172 pass / 0 fail. Corrigido flake em "AuthGuard standalone" (contava todas as chamadas de console.error; agora filtra pelo prefixo `[asterflow:auth]`).
- coreRequests restantes: nenhum bloqueante. Workarounds locais mantidos: fallback de AuthTokenSource.query para URLSearchParams caso o core mude o formato de `request.url.getSearchParams()`.

# plugin-auth — status

- Fase: FIX round 4 concluído. Checks escopados verdes (eslint, typecheck filtrado, bun test 38/38, tstyche 8/8).
- Cobertura: todo arquivo em plugins/auth/src com 100.00 em % Lines (métrica exigida).
- % Funcs: AuthStrategy.ts (75.00) e AuthResult.ts (85.71) ficam abaixo de 100 por artefato de contagem do Bun
  (funções sintéticas: inicializador de campo `sources`, membros abstratos/assinaturas de overload). Todos os
  métodos reais (challenge base, quote, isServerFailure, worst) têm testes diretos em test/auth.test.ts
  (~linhas 438-512 e 565-589), incluindo realm com aspas/barra/CR-LF em teste de integração.
- AuthStrategy.challenge: parâmetro `params` agora só na assinatura de overload; sem eslint-disable.
