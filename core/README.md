<div align="center">

# AsterFlow

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=core&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/asterflow?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> The core framework - ties together adapters, routing, plugins and responses into one typed `AsterFlow` app.

## 📦 Installation

```bash
bun install asterflow
```

### ✨ Features

- **`new AsterFlow(options)`** - creates an app around a `driver` (an `@asterflow/adapter` instance, defaults to `adapters.node`)
- **`.controller(route)`** - registers an already-built `Method` or `Router` instance (`Method.type(...).handler(...)`, `router.path(...).type(...).handler(...)`)
- **`.middleware({ basePath, controllers })`** - registers a group of controllers under a shared path prefix
- **Route `use` middlewares run first** - a route's middleware chain runs before schema validation, and any middleware can return a response to short-circuit the request before the body is even parsed
- **Schema validation** - if the route has a schema, the parsed body is validated after middlewares pass and before the handler runs
- **Plugin system** - `.use(plugin, config)` registers an `@asterflow/plugin` instance, applies its instance extensions, and wires up its `beforeInitialize`/`afterInitialize`/`onRequest`/`onResponse`/`onSend`/`beforeClose`/`onClose` hooks
- **Graceful shutdown** - `app.close({ force? })` runs the plugins' `beforeClose`, stops the server (`driver.close()`) and runs `onClose`. Concurrent calls share one promise; once it settles, a new `close()` runs again, so listen → close → listen → close works and a failed close can be retried. A `close()` issued while `listen()` is still starting waits for it and then stops that server. Calling `listen()` again while the app is listening throws
- **Streaming request bodies** - the core reads `request.getBody()` before middlewares and the handler, which buffers the body. Streaming consumers (proxies, uploads) either claim `request.getBodyStream()` in an `onRequest` hook, or mark the route with `.extend({ rawBody: true })`: the core then skips the body read and the schema, and the handler reads the live stream
- **Merged plugin context** - every plugin's context is resolved once, when `.listen()` is called, and handed to every handler as `context.plugins` (not recomputed per request)
- **Trie-based route matching** - routes are stored and matched with `reminist`, keyed by HTTP method
- **Full type inference** - registering a route narrows the app's type so its path, params, schema and middleware context are known at every call site

## ❓ How to Use

Build routes with `Method`/`Router` and start the server with `.listen()`. This route validates its body with a middleware-provided context before running:

```ts
import { AsterFlow } from 'asterflow'
import { Method, Middleware } from '@asterflow/router'
import { z } from 'zod'

const auth = new Middleware({
  name: 'auth',
  onRun({ request, response, next }) {
    if (!request.getHeaders().authorization) {
      return response.unauthorized({
        error: 'UNAUTHORIZED',
        code: 'MISSING_TOKEN',
        message: 'Missing token'
      })
    }
    return next({ userId: 42 })
  }
})

const app = new AsterFlow() // defaults to the Node adapter

app.controller(
  Method.type(Method.POST)
    .use([auth])
    .schema(z.object({ name: z.string() }))
    .handler(({ schema, userId, response }) => {
      return response.created({
        message: 'User created',
        data: { id: userId, name: schema.name }
      })
    })
)

app.listen({ port: 3000 })
```

Plugins register onto the same instance with `.use()` and can add their own instance methods:

```ts
import { AsterFlow } from 'asterflow'
import { fsRoutingPlugin } from '@asterflow/fs'
import './routes.gen'

const app = new AsterFlow()
  .use(fsRoutingPlugin)

app.listen({ port: 3000 })
```

Stop the server with `app.close()`; `app.driver.server` exposes the native server while it runs:

```ts
await app.listen({ port: 3000 })
process.on('SIGTERM', () => app.close())
```

## 🔗 Related Packages

- [@asterflow/adapter](https://www.npmjs.com/package/@asterflow/adapter) - supplies the `driver` (Bun, Node, Express, Fastify) that `.listen()` delegates to
- [@asterflow/router](https://www.npmjs.com/package/@asterflow/router) - `Method`/`Router`/`Middleware` classes registered by `.controller()` and `.middleware()`
- [@asterflow/plugin](https://www.npmjs.com/package/@asterflow/plugin) - plugin instances and types consumed by `.use()`
- [@asterflow/response](https://www.npmjs.com/package/@asterflow/response) - `AsterResponse` is what every request handler works with and returns
- [@asterflow/request](https://www.npmjs.com/package/@asterflow/request) - supplies the `Request` type passed into every route and middleware handler

## 📄 License

This project is licensed under the [MIT License](../LICENSE).

## Roteamento, hooks e limites (adições compatíveis)

- **HEAD**: sem rota `head` própria, `HEAD` usa a rota `GET` e sai sem corpo (cabeçalhos e `Content-Length` do GET; RFC 9110 §9.3.2). Uma rota `head` explícita vence.
- **`'all'`**: `new Method({ methods: ['all'] })` casa qualquer verbo; um verbo específico no mesmo path vence.
- **`app.findRoute(method, pathname)`**: a mesma busca que o core usa (exato → HEAD→GET → `'all'`).
- **`app.plugin(plugin | name)`**: contexto de um plugin sem colisão de chaves (o `plugins` dos handlers continua achatado). Com o objeto `Plugin` o retorno é tipado. Nos handlers use `instance.plugin(jwtPlugin)` (o `instance` já está nos args); o argumento `plugins` pode ser tipado por augmentation: `declare module '@asterflow/router' { interface PluginContexts { secret: string } }`.
- **`maxBodyBytes`** (`new AsterFlow({ maxBodyBytes: 1_048_576 })`): corpo acima do limite (inclusive chunked) responde 413 `PAYLOAD_TOO_LARGE`. Vale para `getBody()` e `getBodyStream()` em todos os adapters. Express/Fastify sem body parser: o AsterFlow lê o corpo contando bytes. Com parser: o `Content-Length` e corpos `string`/`Buffer` (ou `req.rawBody`) são checados; um JSON chunked já parseado não tem tamanho cru, então configure também `express.json({ limit })`. No Fastify o limite vira o `bodyLimit` da rota (413 do próprio Fastify antes de bufferizar). O 413 do core leva `Connection: close`.
- **`body`** (`{ drainCap?, drainTimeoutMs? }`): drenagem do upload depois de um 413 em `getBody()` e `getBodyStream()`, por app, nos 4 adapters. Vence o static `Request.drainCap` de uma subclasse; sem nenhum dos dois vale o padrão de processo (`BodyLimit` no Bun, `IncomingBody` no Node/Express/Fastify). Ver o README de `@asterflow/request`.
- **`trustProxy`** (`boolean`): padrão de `request.getOrigin()` para confiar em `Forwarded` (RFC 7239) e `X-Forwarded-Proto`/`X-Forwarded-Host`. Só ligue atrás de um proxy que reescreve esses cabeçalhos; `getOrigin({ trustProxy })` na chamada vence.
- **Ordem dos hooks**: `plugin.on(event, fn, { order: 'first' | 'last', priority })`; sem opções vale a ordem de registro.
- **`onFinal`** e **`onSend` com `{ final: true }`**: ver `@asterflow/plugin`.

## Busca de rota com parâmetros (`matchRoute`)

`app.matchRoute(method, pathname)` devolve um `RouteMatch` (`entry`, `route`, `params`, `url`, `isDynamic`) ou `undefined`. Escolhe a rota como o roteamento do core (método exato, `HEAD` cai em `GET`, depois `'all'`) e aplica o mesmo parser de URL do `handleRequest`. `params` é preguiçoso: um valor inválido (ex.: `abc` em `:id.number`) só lança quando é lido. Funciona antes do `listen()`. `findRoute()` continua igual (é `matchRoute()?.entry`). `match.tryParams()` não lança: devolve `{ ok: true, params }` ou `{ ok: false, error }` (`error` é um `ErrorLog`, reexportado por `@asterflow/core`). `RouteMatch<Entry, Params>` aceita o tipo dos params no segundo parâmetro (padrão `Record<string, unknown>`), então `params`, `parse()` e `tryParams()` dispensam casts.

```ts
const match = app.matchRoute('GET', '/users/42?x=1')
match?.params // { id: 42 }
```

## Rodada 3

- `ValidationIssues.from(error)` é a conversão de issues do 422 `VALIDATION_FAILED`, exportada para plugins.
- O `listen()` avisa (`logger.warn`) quando dois plugins colidem numa chave do objeto `plugins` achatado. Para evitar, use `flatten: false` no plugin.
- `app.plugin()` também aceita o plugin construído (`args.plugin`) e nomes tipados por `PluginRegistry`.
