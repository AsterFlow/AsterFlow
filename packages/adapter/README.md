<div align="center">

# @asterflow/adapter

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=packages%2Fadapter&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/adapter?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> Wires a runtime's native server (Bun.serve, Node's `http`, Express, Fastify) into AsterFlow, converting native requests to `Request` and sending back `AsterResponse` the same way regardless of runtime.

## 📦 Installation

```bash
bun install @asterflow/adapter
```

### ✨ Features

- **`adapters`** - a ready-made `Adapter` instance for each runtime: `adapters.bun`, `adapters.node`, `adapters.express`, `adapters.fastify`
- **`Runtime`** - the enum (`Bun`, `Node`, `Express`, `Fastify`) that types requests, listen arguments, and adapters to their runtime
- **`Adapter`** - a small class holding a `runtime`, a `listen(...)` function typed to that runtime's native `listen`/`serve` signature, and an `onRequest` hook that AsterFlow assigns to route native requests into its handler
- **Request conversion per runtime** - each adapter calls the matching `create*Request` factory from `@asterflow/request` (`createBunRequest`, `createNodeRequest`, `createExpressRequest`, `createFastifyRequest`) before handing the request to `onRequest`
- **Fallback response** - if `listen()` is called before `onRequest` is set, every adapter responds with a 500 instead of crashing
- **Native server and lifecycle** - after `listen()`, `adapter.server` is the runtime's server (`http.Server` for Node/Express/Fastify, `Bun.Server` for Bun) and `adapter.close({ force? })` stops it
- **Upgrade / WebSocket hooks** - `adapter.onUpgrade(handler)` and `adapter.upgrades` let a plugin take over HTTP upgrade requests on every runtime
- **`onSend`** - a per-app callback that sees every outgoing response (route, 404, short-circuit, 422, thrown errors, adapter errors) right before it is sent; the core wires it to the plugins' `onSend` hooks
- **Error-to-response conversion** - `Adapter.dispatch` turns a thrown value (an `Error`, an already-built `AsterResponse`, or anything else) into the standard JSON 500, built with the app's effective `AsterResponse` class (mixins apply), instead of hanging the connection

## ❓ How to Use

Pick an adapter and pass it as the `driver` when creating an AsterFlow app — everything else (routes, `.listen()`) stays the same:

```ts
import { AsterFlow } from 'asterflow'
import { adapters } from '@asterflow/adapter'

const app = new AsterFlow({ driver: adapters.bun }) // or adapters.node, adapters.express, adapters.fastify

app.listen({ port: 3000 })
```

Express and Fastify need their own instance passed through `listen`, since AsterFlow mounts a catch-all route on it rather than starting its own server:

```ts
import { AsterFlow } from 'asterflow'
import { adapters } from '@asterflow/adapter'
import express from 'express'

const app = new AsterFlow({ driver: adapters.express })

app.listen(express(), 3000)
```

## 🔌 Server, close and upgrades

Every app gets its own driver (cloned from the `adapters.*` singleton), so `server`, `handle`, `upgrades` and `onSend` are per app: closing one app never stops another.

```ts
const app = new AsterFlow({ driver: adapters.node })
await app.listen({ port: 3000 })

app.driver.server // http.Server (Bun.Server with adapters.bun); undefined before listen and after close
await app.close() // plugin beforeClose -> driver.close() -> plugin onClose
await app.close({ force: true }) // also drops in-flight requests, keep-alive and upgraded sockets
```

`close()` without `force` waits for in-flight requests and open WebSockets, so a WebSocket plugin should close its sockets in `beforeClose`.

- **Grace period** - `close({ graceMs })` bounds the graceful close on every adapter: after `graceMs` the remaining connections (in-flight requests, SSE, slow downloads, websockets) are force-closed as with `force`. **Defaults differ across adapters:** Bun defaults to **3000 ms** (Bun 1.4's graceful `server.stop()` sometimes never resolves after a request whose body was cancelled by `maxBodyBytes`; after the grace period `stop(true)` is awaited at most 1000 ms more, so the total of 4 s stays under bun:test's 5 s hook timeout). Node/Express/Fastify default to `Infinity` (unbounded wait, as before). Pass `graceMs: Infinity` on Bun for the old unbounded wait. **Behaviour change on Bun:** long requests and open websockets were waited on indefinitely before; now they are force-closed after 3 s unless you close them in `beforeClose` or pass `Infinity`. In test teardown (`afterEach`) prefer a small value, e.g. `app.close({ graceMs: 500 })`.

- `adapter.close()` clears `handle` only after the server stopped. If stopping fails, the promise rejects, `handle` stays set and `close()` can be retried. Concurrent calls share one promise (`adapter.closing`).
- A second `listen()` while `handle` is set fails (the Node and Express adapters reject, Bun and Fastify report to the callback) instead of leaking the first server. `app.listen()` checks this too and also covers a `listen()` that is still starting; `app.close()` waits for a pending `listen()`.
- Express: a trailing callback in the `listen` arguments is called once the server is listening, or with the error (port in use) — the promise rejects in that case too.

### Streaming request bodies on Fastify

Fastify's content-type parsers consume JSON and text bodies before AsterFlow sees them, so `request.getBodyStream()` is `null` for those. For a proxy or upload app, replace the parsers on your instance before `app.listen()`:

```ts
const instance = fastify()
instance.removeAllContentTypeParsers()
instance.addContentTypeParser('*', (_request, _payload, done) => done(null))
await app.listen(instance, { port: 3000 }, () => {})
```

On Express, mount streaming routes without a body parser (`express.json()`); on Node and Bun the stream is available by default (see the `rawBody` route option in `asterflow`'s README).

### Upgrade handlers

`adapter.onUpgrade(handler)` registers a handler and returns a function that removes it. Handlers run in order and the first one that returns `true` owns the request.

- **Node / Express / Fastify** - the context is `{ runtime, request, raw: IncomingMessage, socket, head, server }`. The `'upgrade'` listener is only attached to the `http.Server` when a handler exists (also when the first one is added after `listen()`), so apps without WebSockets keep Node's default behaviour. An upgrade no handler claims gets a raw `HTTP/1.1 426 Upgrade Required` with `Connection: close`; one whose handler throws has its socket destroyed. Difference from Bun: there an unclaimed upgrade falls through to normal routing. On Node versions with the `shouldUpgradeCallback` server option (24.9+), the Node adapter (not Express/Fastify, which create their own server) uses it so `Upgrade: h2c` (sent by `curl --http2` on plain HTTP) and any upgrade while no handler is registered go through normal routing as well.
- **Bun** - the context is `{ runtime, request, raw: Request, server }`; the handler calls `server.upgrade(raw, { data })` and **must return its boolean result** (returning `true` when the upgrade did not happen leaves Bun without a response). If a handler returns `true` while no Bun websocket handler is registered, the upgrade cannot have happened: the adapter logs an error and routes the request normally. Bun needs the socket handlers in `Bun.serve({ websocket })`: register them with `adapter.upgrades.setBunWebSocket({ open, message, close })` before `listen()` (for example in the plugin's `beforeInitialize`). A registration after `listen()` reloads the server; passing `websocket` to `listen()` as well is a conflict reported to the listen callback. A declined upgrade falls through to normal routing, so a route can answer `426`.

```ts
Plugin.create({ name: 'ws' }).on('beforeInitialize', (app) => {
  app.driver.upgrades.setBunWebSocket({ message: (ws, message) => ws.send(message) })
  app.driver.onUpgrade(({ raw, server }) => server.upgrade(raw, { data: {} }))
})
```

`request` is built with the app's effective `Request` class (mixins apply). `close`, `upgrade` and `dispatch` are prototype methods, so plugin mixins on `Adapter` can wrap them.

## 🔗 Related Packages

- [@asterflow/request](https://www.npmjs.com/package/@asterflow/request) - supplies the `create*Request` factories each adapter calls to build a typed `Request` from the runtime's native one
- [@asterflow/response](https://www.npmjs.com/package/@asterflow/response) - `AsterResponse` is what `onRequest` must return; adapters convert it to the runtime's native response and use it to build fallback/error responses
- Depended on by [asterflow](https://www.npmjs.com/package/asterflow) - the core framework picks a `driver` from `adapters`, sets its `onRequest`, and delegates `app.listen(...)` to `driver.listen(...)`

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).

## `onFinal`, `maxBodyBytes` e Express

- `adapter.onFinal(request, response, error?)`: chamado por `dispatch()` uma vez por pedido, depois do envio, com a resposta que realmente saiu (inclusive o 500 de fallback). Erros dele são logados e engolidos. O core o liga aos hooks `onFinal`.
- `adapter.maxBodyBytes`: copiado para `request.maxBodyBytes` em `dispatch()`.
- O adapter Express desliga `x-powered-by` no app passado ao `listen()`.
- `HEAD`: depois dos `onSend`, `dispatch()` chama `response.asHead()`; `serialize()`/`getOutgoing()` saem com corpo `null` (cabeçalhos e `Content-Length` do `GET` mantidos, stream liberado) em qualquer transporte, inclusive adapters customizados.
- Corpo acima do limite: os adapters Node/Express/Fastify ligam a mensagem à `ServerResponse` (`IncomingBody.link`); o resto do corpo é drenado e o socket só fecha depois que o 413 (com `Connection: close`) terminou de sair.
- Adapter customizado (sobre `IncomingMessage`/`ServerResponse`): chame `IncomingBody.link(req, res)` antes do `dispatch`. Sem isso, o corpo descartado é destruído após `IncomingBody.drainGraceMs` (padrão 1000 ms) e um handler/`onSend` mais lento que isso perde o 413.
- Limite x body parsers: Fastify recebe `bodyLimit: maxBodyBytes` nas rotas (o parser responde 413 antes de bufferizar). No Express, um corpo que `express.json()`/`urlencoded()` já transformou em objeto só é checado pelo `Content-Length`; um chunked desses fica limitado apenas pelo `limit` do próprio parser. Por isso o adapter avisa (`logger.warn`) quando há parser montado e `maxBodyBytes` definido: configure o `limit` do parser igual ou remova o parser e deixe o AsterFlow ler o corpo.

## Trocar o `websocket` do Bun

`upgrades.setBunWebSocket()` continua aceitando um único registro. Para trocar o handler, use `upgrades.replaceBunWebSocket(handler)`, que não lança e pode ser chamado entre ciclos `listen()`/`close()` ou com o servidor no ar (aí o adapter faz `server.reload()`). `upgrades.clearBunWebSocket()` remove o handler a partir do próximo `listen()`; com o servidor no ar, o Bun continua com o handler atual (o adapter trata os upgrades como aceitos por ele, sem rotear o pedido de novo). Um `server.reload()` só vale para conexões novas: sockets já abertos seguem com o handler anterior. Se o `reload()` falhar, o erro vai para o logger do adapter e o handler anterior continua ativo. O registro é por app. Um `listen()` que recebeu `params.websocket` ignora trocas posteriores e registra um erro no log. O handler ignorado continua no registro, então o próximo `listen()` com `params.websocket` lança o erro de conflito ("use only one"); chame `upgrades.clearBunWebSocket()` antes de reiniciar o servidor.

## Changelog

- **Unreleased** - Bun: `close()` without `graceMs` now waits at most 3000 ms for in-flight requests and open websockets, then force-closes (`stop(true)`, awaited at most 1000 ms more). Before, it waited indefinitely. Pass `close({ graceMs: Infinity })` for the old behaviour. Node/Express/Fastify still default to `Infinity`; aligning the defaults across adapters is planned for the next major version.
