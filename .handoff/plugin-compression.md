## STATUS: DONE (score 10/10/10, 100% lines)

Data: 2026-11-16 (cleanup core APIs, fase de testes extensivos).

- Coverage (% Lines): AcceptEncoding 100.00, CompressibleType 100.00, Compressor 100.00, compressionExtension 100.00, index 100.00.
- bun test test/compression*.test.ts: 158 pass / 0 fail (inclui compression-static). Suite completa: 1481 pass / 0 fail (59 arquivos).
- tstyche 4/4, eslint e typecheck limpos nos paths do plugin.
- onSend com { order: 'last' }; tipos AnyAsterRequest/HookRoute; 304 usa o Content-Type preservado pelo core (inferência por extensão mantida só como fallback defensivo).
- coreRequests: nenhum.


## CLEANUP (core APIs) — round 1 FIX: DONE

Data: 2026-11-16. Origem: .handoff/core-fixes.md.

- index.ts: onSend registrado com `{ order: 'last' }` (HookOptions); JSDoc atualizado (não precisa mais ser registrado por último).
- Compressor.apply/revalidate tipados com `AnyAsterRequest` (@asterflow/request) e `HookRoute` (@asterflow/plugin); `RouteLike` e o `Partial<getPathname>` removidos.
- 304: fallback por extensão MANTIDO — core preserva Content-Type no 304 (usado direto), mas @asterflow/static o remove de propósito (StaticResponse.ts, RFC 9110 §15.4.5); comentário reescrito como interop com static.
- README: linha de uso e seção Ordering reescritas (order 'last'; só outro hook 'last' registrado depois ou `final` roda após).
- Testes: describe.each ['compression-first','mutator-first'] com plugin cujo onSend troca o corpo e define ETag forte -> gzip decodifica no corpo novo, ETag W/"x", Content-Length = bytes comprimidos (falha sem order:'last', verificado). tstyche: apply aceita os campos de OnSendArgs.
- Checks: bun test test/compression*.test.ts 157 pass / 0 fail; 100.00% lines em todo plugins/compression/src; ESLint, tstyche 4/4, typecheck limpos.
- coreRequests: nenhum (ordem de onSend resolvida pelo core).

## STATUS (anterior): DONE (score 10/10/10, 100% lines)

Data: 2026-11-16 (follow-up static interop, fase de testes extensivos).

- Coverage: 100.00% lines em AcceptEncoding, CompressibleType, Compressor, compressionExtension, index.
- bun test test/compression*.test.ts: 155 pass / 0 fail (inclui compression-static nas duas ordens: precompressed br/gz, HEAD, Range 206/416, If-Range, 304).
- tstyche 3/3; ESLint e typecheck limpos nos caminhos de compression.
- Suite completa: 1382 pass / 1 fail (maxBodyBytes > BodyLimit, outro workflow).
- coreRequests (resolvido depois, ver CLEANUP): prioridade/ordem de hooks onSend.

## FOLLOW-UP (static interop) — round 1 FIX: DONE

Data: 2026-11-16. Origem: .handoff/plugin-static.md.

- test/compression-static.test.ts (novo): describe.each nas duas ordens ([static, compression] e [compression, static]), fixture em mkdtemp (app.js + .br + .gz, style.css > threshold), static com precompressed + etag 'strong'. Cobre variantes br/gzip byte-a-byte (Content-Length/ETag forte/Accept-Ranges intactos), HEAD de variante, compressão on-the-fly (gzip, Accept-Ranges none, ETag W/), HEAD == GET nos headers de coding, Range 206 (fatia identity + Vary), 416 sem coding, If-Range com ETag enfraquecido -> 200 completo, If-Range forte -> 206 identity, If-None-Match forte e W/ -> 304 vazio sem coding. 26 pass.
- Compressor: 416 excluído explicitamente (isPartial: 206/416/Content-Range); parciais agora recebem Vary: Accept-Encoding quando o 200 receberia (RFC 9110 §15.3.7), sem recodificar; HEAD com Blob vazio usa o Content-Length declarado (HEAD do static espelha o GET).
- test/compression.test.ts: rota /unsatisfiable (416 sem Content-Range), /pre-gzipped (bytes idênticos, ETag e Accept-Ranges intactos).
- package.json: devDependency @asterflow/static (workspace:../static), sem bun install.
- README: seção "With @asterflow/static".
- Checks: bun test test/compression*.test.ts 150 pass / 0 fail; 100.00% lines em todo plugins/compression/src; ESLint, tstyche 3/3, typecheck limpos.
- Pendente: nenhum. coreRequests: ordem/prioridade de onSend (inalterado).

## STATUS: DONE (score 10/10/10, 100% lines)

Data: 2026-11-16.

- Coverage (bun test --coverage test/compression*.test.ts): 100.00% lines em AcceptEncoding, CompressibleType, Compressor, compressionExtension, index (funcs: AcceptEncoding 80, CompressibleType 50 — artefato de static fields; todas as linhas cobertas).
- test/compression.test.ts: 120 pass / 0 fail. tstyche 3/3. ESLint e typecheck limpos nos caminhos de compression.
- Suite completa: 1256 pass / 9 fail (todas em http-proxy e websocket, outros workflows).
- coreRequests restantes: prioridade/ordem de hooks onSend (compressão deve rodar por último).

## STATUS: IMPLEMENTED (100% lines)

Data: 2026-11-16.

- Fonte: plugins/compression/src (index, controllers/{Compressor,AcceptEncoding,CompressibleType,compressionExtension}, types/{compression.ts,asterflow.d.ts}); README.
- Testes: test/compression.test.ts 70 pass / 0 fail; coverage 100% lines em todos os arquivos. tstyche test-d/compression.test-d.ts 3/3. ESLint e typecheck limpos nos caminhos de compression.
- Decisões: zstd opt-in (padrão ['br','gzip','deflate']); HEAD só recebe Vary; falha do zlib → identity + logger.warn; identity explícito com q maior vence a coding.
- coreRequests: prioridade/ordem de hooks onSend (compressão por último).
