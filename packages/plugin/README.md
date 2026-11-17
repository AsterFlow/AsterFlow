<div align="center">

# @asterflow/plugin

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=packages%2Fplugin&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/plugin?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> The plugin-authoring system used to build AsterFlow plugins - a typed builder for context, config and lifecycle hooks.

## 📦 Installation

```bash
bun install @asterflow/plugin
```

### ✨ Features

- **Fluent builder:** chain `.config()`, `.decorate()`, `.derive()`, `.extends()` and `.on()` off a single `Plugin.create({ name })` call.
- **Typed config with defaults:** `.config()` sets the plugin's default config and infers its shape.
- **Static and derived context:** `.decorate()` injects a fixed value; `.derive()` computes a value from the config and context already built, lazily, when the plugin is registered.
- **Instance extensions:** `.extends()` adds new properties/methods to the AsterFlow instance, computed from the app and the plugin's context.
- **Lifecycle hooks:** `.on()` registers handlers for `beforeInitialize`, `afterInitialize`, `onRequest`, `onResponse`, `onSend`, `beforeClose` and `onClose`.
- **Type inference end-to-end:** every chained call narrows a single `Props` type, so config, context and extensions stay typed without manual generics.

## ❓ How to Use

Build a plugin with `Plugin.create`, then chain the pieces it needs. This one adds a config option and exposes a method on the AsterFlow instance:

```ts
import { Plugin } from '@asterflow/plugin'

export const fsRoutingPlugin = Plugin.create({ name: 'fs-routing' })
  .config({ routes: [] as unknown[] })
  .extends((instance, context) => ({
    registerRoutes() {
      for (const route of context.routes) instance.controller(route)
    }
  }))
  .on('beforeInitialize', (instance, context) => instance.registerRoutes())
```

`.decorate()` and `.derive()` build up the plugin's context the same way - `decorate` for a static value, `derive` for one computed from config/context:

```ts
const withGreeting = Plugin.create({ name: 'greeting' })
  .decorate('appName', 'My App')
  .derive('greeting', (context) => `Hello, ${context.appName}!`)
  .on('afterInitialize', (_app, context) => console.log(context.greeting))
```

The finished plugin is registered on an app with `app.use(fsRoutingPlugin, { routes: [...] })`.

## 🪝 Hooks

| Hook | Arguments | When |
| --- | --- | --- |
| `beforeInitialize` | `(app, context, logger)` | `listen()`, before the server starts (register upgrade/WebSocket handlers here) |
| `afterInitialize` | `(app, context, logger)` | `listen()`, after the server started |
| `onRequest` | `{ instance, router?, request, response, plugin, context, logger }` | every request, before routing; returning an `AsterResponse` short-circuits it |
| `onResponse` | same | after a matched route handler ran (not for 404, short-circuits or errors) |
| `onSend` | same | **every** response right before it is sent: routes, 404, short-circuits, 422, thrown errors and adapter errors. `router` is `undefined` when no route matched. Returning an `AsterResponse` replaces the outgoing one for the next hooks; a hook that throws is logged and the response becomes the standard 500, which still goes through the remaining `onSend` hooks (so helmet/CORS/compression registered later still handle it; headers set on the replaced response by earlier hooks are gone) |
| `beforeClose` | `(app, context, logger)` | `app.close()`, before the server stops (close WebSockets/SSE here) |
| `onClose` | `(app, context, logger)` | `app.close()`, after the server stopped |

`onSend` is the place for headers that must be on every response (helmet, CORS) and for body rewrites (compression):

```ts
Plugin.create({ name: 'powered-by' }).on('onSend', ({ response }) => {
  response.setHeader('X-Powered-By', 'AsterFlow')
})
```

`beforeClose`/`onClose` also run when `app.close()` is called before `listen()`.

## 🧬 Mixins

Plugins can rewrite framework classes (`AsterResponse`, `Request`, `Adapter`, `AsterFlowInstance`, `Logger`, or another plugin's classes such as `MultipartParser`), inspired by Sponge Mixin / Horizon. Mixins are **per app**: they only apply to the app that calls `app.use(plugin)`, and are compiled once on `listen()` into a subclass, so the original class stays untouched and apps without mixins pay nothing.

```ts
import { CallbackInfo, Mixin, Plugin } from '@asterflow/plugin'
import { AsterResponse } from '@asterflow/response'

@Mixin.target(AsterResponse, { priority: 1000 })
class Stamp extends Mixin.of(AsterResponse) {           // `this` is typed as AsterResponse
  @Mixin.inject('success', 'before')
  stamp(info: CallbackInfo<[Record<string, unknown>]>) {
    info.args[0] = { ...info.args[0], stamped: true }  // change args, or info.cancel(value)
  }

  @Mixin.around('send')
  timed(proceed: (data: unknown) => AsterResponse, data: unknown) {
    return proceed(data)
  }

  @Mixin.overwrite('status') replaceStatus(code: number) { return this }
  @Mixin.accessor('context') accessor ctx: unknown       // read/write a private field
  hello() { return 'new method' }                        // undecorated => added
}

export const stampPlugin = Plugin.create({ name: 'stamp' }).mixin(Stamp)
```

The same without decorators:

```ts
Plugin.create({ name: 'stamp' }).mixin(
  Mixin.into(AsterResponse)
    .inject('success', 'before', (info) => { info.args[0] = { ...info.args[0], stamped: true } })
    .around('send', function (proceed, data) { return proceed(data) })
    .add({ hello() { return 'new method' } })
)
```

| Operation | Effect |
| --- | --- |
| `overwrite(method, fn)` | Replaces the method. Highest priority wins; equal priorities throw on `listen()`. |
| `around(method, fn)` | `fn(proceed, ...args)` wraps the call; higher priority is the outer layer. |
| `inject(method, 'before', fn)` | Runs first; may change `info.args` or `info.cancel(value)`. |
| `inject(method, 'after', fn)` | Runs after; may replace `info.returnValue`. Async methods are awaited, sync ones stay sync. |
| `accessor(property, field)` | Exposes a field (TS `private`/`protected` included; not `#private`). |
| `add(members)` | Adds new members; a name that already exists throws (use `overwrite`). |

Notes:
- Mixins must be registered before `listen()`; `use()` with mixins afterwards throws.
- Core internals are overridable: `AsterFlowInstance.handleRequest`, `runHandler`, `addEntry`, `runLifecycle`.
- Types of added members are not inferred: augment them with `declare module` (see `@asterflow/multipart`).
- Decorators are TC39 stage 3 (TS 5+, no `experimentalDecorators`).

## 🔗 Related Packages

- Depended on by [asterflow](https://www.npmjs.com/package/asterflow) - the core framework consumes plugin instances and their types to power `app.use()`.
- Depended on by [@asterflow/multipart](https://www.npmjs.com/package/@asterflow/multipart) - built as a plugin with `Plugin.create()`.
- Depended on by `@asterflow/fs` - built as a plugin with `Plugin.create()`.

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).

## Ordem dos hooks, resposta final e config obrigatória

```ts
Plugin.create({ name: 'cors' })
  .on('onSend', addHeaders, { final: true })          // roda por último, inclusive sobre o 500 que substitui um hook que lançou
  .on('onRequest', check, { order: 'first', priority: 10 })
  .on('onFinal', ({ response, error }) => metrics(response, error)) // depois do envio, uma vez por pedido (só observar)
```

- Ordem: `order` (`'first'`, padrão, `'last'`) → `priority` (maior primeiro) → ordem de registro. Vale para `onRequest`, `onResponse`, `onSend`, `onFinal` e os hooks de ciclo de vida. As opções ficam em `Plugin.hookMeta`; o formato de `hooks` não muda.
- `onFinal` recebe a resposta que realmente saiu (rota, substituta, 500 do core ou o 500 de fallback do adapter). Os cabeçalhos já foram escritos: para alterar, use `onSend` com `{ final: true }`.
- `.requires<{ secret: string }>()`: chaves sem default; `app.use(plugin)` sem elas é erro de compilação.
- Tipos: `HookArgs.request` é `AsterRequest<Runtime>`; `HookRoute`, `OnRequestArgs`, `OnSendArgs`, `OnFinalArgs`, `HookOptions` e `Runtime` (só tipo) são exportados.
- Contexto de outro plugin: `instance.plugin(jwtPlugin)` dentro de um hook.
- Tipos do request: `HookArgs.request` é `AnyAsterRequest` (`AsterRequest<Runtime>`, exportado por `@asterflow/plugin` e `@asterflow/request`). Migração: troque parâmetros tipados como `AsterRequest` (Node por padrão) por `AnyAsterRequest` e o `request as AsterRequest` deixa de ser necessário.

## Mixin registrado uma vez (`once`)

Usar o mesmo plugin duas vezes (ex.: com dois prefixos) registra os mesmos mixins duas vezes. Por padrão isso continua sendo um `MixinConflictError`. Com `once: true`, a mesma instância de mixin entra uma vez só por app: `Mixin.into(Alvo, { once: true })` ou `@Mixin.target(Alvo, { once: true })`. Um mixin recriado dentro de `build(config)` também é deduplicado quando os dois registros têm `once: true`, o mesmo plugin dono, o mesmo `name` e o mesmo alvo (prefira mesmo assim criar o mixin no escopo do módulo). Mixins diferentes que sobrescrevem o mesmo método continuam conflitando. A opção é opt-in: o plugin precisa marcar seus mixins.

```ts
import { Mixin, Plugin } from '@asterflow/plugin'
import { AsterResponse } from '@asterflow/response'

// No escopo do módulo: a mesma instância nos dois registros.
const StaticResponse = Mixin.into(AsterResponse, { once: true })
  .inject('send', 'before', (info) => { /* ... */ })

const serveStatic = Plugin.create({ name: 'static' })
  .config({ root: 'public', prefix: '/' })
  .mixin(StaticResponse)

app
  .use(serveStatic, { root: 'public', prefix: '/' })
  .use(serveStatic, { root: 'assets', prefix: '/assets' }) // o mixin entra uma vez só
```

## Rodada 3: tipagem, achatamento e contexto em mixins

- `.requires<R>().config<T>(defaults)` aceita defaults `Omit<T, keyof R>`, sem cast.
- `app.plugin(plugin)` é tipado pelo plugin, e `app.plugin({ name, context })` (o plugin construído dos hooks) pelo `context`. Pelo nome, declare `interface PluginRegistry { nome: Tipo }` por augmentation de `@asterflow/plugin`.
- `Plugin.create({ name, flatten: false })` ou `.flatten(false)` tira o contexto do objeto `plugins` achatado. Quando dois plugins achatados usam a mesma chave, o `listen()` registra um `logger.warn` com a chave e os dois nomes, e o último plugin vence, como antes.
- `.optionalDependency(outro, { requiresWhenAbsent: ['secrets'] })`: se `outro` não estiver registrado e a chave faltar, o `listen()` lança `PluginConfigError`. A checagem é só em runtime, porque o tipo de `app.use()` não sabe quais plugins o app terá. Declare essas chaves como opcionais.

  Exemplo do erro e da correção:

  ```ts
  const session = Plugin.create({ name: 'session' })
    .config<{ secrets?: string[] }>({})
    .optionalDependency(cookiePlugin, { requiresWhenAbsent: ['secrets'] })

  app.use(session) // sem cookiePlugin e sem secrets
  await app.listen({ port: 3000 })
  // PluginConfigError: Plugin "session" requires "secrets" when plugin "cookie" is not registered

  // Correção: registre o plugin opcional...
  app.use(cookiePlugin).use(session)
  // ...ou passe a chave.
  app.use(session.build({ secrets: ['s3cret'] }))
  ```
- `Mixin.context(this, plugin)`, dentro de um método de mixin, devolve o contexto do plugin no app dono da classe compilada (`ClassRegistry.bindContext`, chamado pelo core). Antes do `listen()` só a config existe.

## Estado por app e por plugin (`PluginState`, rodada 4)

Cada `app.use(plugin)` ganha um `PluginState` próprio, compartilhado por todos os hooks do plugin naquele app (dois apps nunca compartilham). Nos hooks por pedido é `args.state`; nos de ciclo de vida é o 4º argumento.

Schema tipado (só tipo): `Plugin.create({ name: 'x' }).state<{ hits: number }>()`. Os hooks recebem `PluginState<{ hits: number }>`, então `state.get('hits')` é `number | undefined`, `state.set('hits', 'a')` não compila e uma chave fora do schema também não. Sem `.state<S>()`, `set`/`ensure` inferem o tipo do valor e `get` devolve `unknown`. Nos handlers de `plugin.on(...)`, o 4º argumento dos hooks de ciclo de vida é obrigatório no tipo (o core sempre o passa), como `args.state`. Ele só é opcional em `plugin.hooks`, para quem chama um hook direto com 3 argumentos.

```ts
Plugin.create({ name: 'proxy' })
  .on('beforeInitialize', (app, context, logger, state) => { state.set('agent', createAgent()) })
  .on('onRequest', ({ state }) => { const agent = state.get<Agent>('agent') })
```

`get<T>(key)`, `set(key, value)`, `ensure(key, init)`, `has(key)` e `delete(key)`. No tipo dos hooks de ciclo de vida o `state` é opcional só para quem chama o hook direto com 3 argumentos; o core sempre o passa. Para tipar um hook escrito fora de `plugin.on(...)`, use `DefinedPluginHooks` (com `state` obrigatório); `PluginHooks` é o tipo guardado em `plugin.hooks`.
