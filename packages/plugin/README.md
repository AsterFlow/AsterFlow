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
bun add asterflow@next @asterflow/plugin@next
```

### ✨ Features

- **Builder:** chain `.config()`, `.decorate()`, `.derive()`, `.state()`, `.extends()`, `.mixin()` and `.on()` from `Plugin.create({ name })`. Each step returns a new plugin.
- **Typed from end to end:** config, context, state and extension are inferred in the hooks without manual generics.
- **Hooks:** `beforeInitialize`, `afterInitialize`, `onRequest`, `onResponse`, `onSend`, `onFinal`, `beforeClose` and `onClose`.
- **Mixins:** rewrite framework classes for one app only.

## ❓ How to Use

```ts
import { AsterFlow } from 'asterflow'
import { Plugin } from '@asterflow/plugin'

export const greeter = Plugin.create({ name: 'greeter' })
  .config({ greeting: 'Hello' })
  .decorate('mark', '!')
  .derive('suffix', (context) => ` from AsterFlow${context.mark}`)
  .extends(({ context }) => ({
    greet(name: string) { return `${context.greeting}, ${name}` }
  }))
  .on('afterInitialize', ({ instance, context, logger }) => {
    logger.info(instance.greet('world') + context.suffix)
  })

const app = new AsterFlow().use(greeter, { greeting: 'Hi' })
app.greet('Ana') // 'Hi, Ana'
```

- `.config(defaults)`: options of `app.use(plugin, options)`. An option set to `undefined` keeps the default.
- `.requires<{ secret: string }>()`: options without a default; `app.use(plugin)` without them does not compile.
- `.decorate(key, value)` adds a fixed value to the context. `.derive(key, fn)` computes one on every `listen()`, always from the original config. It may be async.
- `.extends(fn)` adds members to the app. A name the app already has (`listen`, `use`, a member of another plugin) throws `PluginConfigError`.

### Plugins are immutable

Every step returns a new plugin, so an exported plugin can be specialized without changing the original. A step whose result is ignored does nothing:

```ts
import { Plugin } from '@asterflow/plugin'

const base = Plugin.create({ name: 'audit' }).config({ level: 'info' })
const verbose = base.on('onRequest', ({ request, logger }) => { logger.info(request.getTarget()) })
// `base` has no hook; `verbose` has one.
```

### Registration rules

- Call `use()` before `listen()`. Later it throws `MixinPhaseError`: the context and the hooks of a plugin are prepared by `listen()`.
- `on()` throws a `TypeError` for an unknown hook name and for a handler that is not a function.
- Two different plugins cannot have the same name. The same plugin can be used twice with different options.
- `Plugin.create({ name, flatten: false })` or `.flatten(false)` keeps the context out of the `plugins` object of the handlers. When two flattened plugins use a key with different values, `listen()` logs a warning and the last one wins.

## 🪝 Hooks

Every hook receives **one** args object with `{ instance, plugin, context, logger, state }` (`instance` is the app with the plugin extension). Request hooks add the request fields.

| Hook | Adds | When |
| --- | --- | --- |
| `beforeInitialize` | - | `listen()`, before the server starts |
| `afterInitialize` | - | `listen()`, after the server started |
| `onRequest` | `request, response, router?, match?` | Every request, before the route handler. Returning an `AsterResponse` stops it there. |
| `onResponse` | same | After a matched route answered, with its handler or without it: a body that cannot be read (400 `INVALID_BODY`, 413), a failed validation (422) or a middleware that refused. Not for a 404, an invalid path parameter, a response returned by `onRequest` or an error thrown by the route. |
| `onSend` | `request, response, router?` | Every response, right before it is sent. Returning an `AsterResponse` replaces it. |
| `onFinal` | `request, response, router?, error?` | After the response was sent, once per request. Observe only. |
| `beforeClose` | - | `app.close()`, before the server stops |
| `onClose` | - | `app.close()`, after the server stopped |

What happens when a hook throws:

| Hook | Result |
| --- | --- |
| `beforeInitialize`, `afterInitialize` | The next hooks do not run and `listen()` rejects. |
| `onRequest`, `onResponse` | The next hooks do not run and the request is answered as an error. |
| `onSend` | Logged. The response becomes the standard 500 and goes through the remaining hooks. Headers set on the replaced response are gone. |
| `onFinal` | Logged. The next hooks run. |
| `beforeClose`, `onClose` | Every other hook still runs. Then `close()` rejects with the error, or with an `AggregateError` when there are several. |

`onSend` is the place for headers that must be on every response:

```ts
import { Plugin } from '@asterflow/plugin'

export const poweredBy = Plugin.create({ name: 'powered-by' })
  .on('onSend', ({ response }) => { response.setHeader('X-Powered-By', 'AsterFlow') }, { final: true })
```

Order: `order` (`'first'`, unset, `'last'`), then `priority` (higher first), then registration order. `final: true` (only for `onSend`) moves the hook after every other one, so it also sees the 500 that replaced a failed response.

To type a handler written outside the chain, use `PluginHookArgs<typeof plugin, 'onSend'>` or `HookArgs<Props, E>`. `instance.plugin(other)` reads the context of another plugin.

## 🗄️ State

Each `app.use(plugin)` has its own `PluginState`, shared by the hooks of that plugin in that app:

```ts
import { Plugin } from '@asterflow/plugin'

export const counter = Plugin.create({ name: 'counter' })
  .state<{ hits: number }>()
  .on('beforeInitialize', ({ state }) => { state.set('hits', 0) })
  .on('onRequest', ({ state }) => { state.set('hits', (state.get('hits') ?? 0) + 1) })
```

`state.get('hits')` is `number | undefined`, and a key or a value outside the schema does not compile. Without `.state<S>()`, `get` returns `unknown`. The other methods are `ensure(key, init)`, `has(key)` and `delete(key)`.

## Add a method to the route chain

A plugin can add a step such as `.cache(60)` to every route. It needs the type, the method and a hook that reads the value:

```ts
import { Plugin } from '@asterflow/plugin'
import { Method, type MethodProps, RouteInspector } from '@asterflow/router'

declare module '@asterflow/router' {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the parameter must match the class
  interface MethodClass<Props extends MethodProps> {
    cache(seconds: number): this
  }
  interface RouteExtensions {
    cache?: number
  }
}

RouteInspector.addMethod('cache', function (seconds: number) {
  return RouteInspector.extend(this, { cache: seconds, requiredPlugins: ['cache'] })
})

export const cachePlugin = Plugin.create({ name: 'cache' })
  .on('onSend', ({ router, response }) => {
    const seconds = router?.definition.extensions.cache
    if (seconds) response.setHeader('Cache-Control', `max-age=${seconds}`)
  })

export default new Method({ path: '/news' })
  .cache(60)
  .handler(({ response }) => response.success([]))
```

`requiredPlugins` makes `listen()` reject when the app did not register the plugin. Without it the option is ignored there, which for a guard means a public route.

`extend()` returns a new route: return it. `addMethod()` throws when the name belongs to the builder or to another plugin.

A plugin that answers the request itself, so that its routes have no `.handler()`, declares it with `RouteInspector.extend(this, { servedBy: '<plugin name>' })`.

## 🧬 Mixins

A mixin rewrites a framework class (`AsterResponse`, `AsterRequest`, `Adapter`, `AsterFlowInstance`, `Logger`) or a class of another plugin. It only applies to the app that uses the plugin. The class is compiled once, on `listen()`, into a subclass: the original does not change.

```ts
import { type CallbackInfo, Mixin, Plugin } from '@asterflow/plugin'
import { AsterResponse } from '@asterflow/response'

@Mixin.target(AsterResponse)
class Stamp extends Mixin.of(AsterResponse) {
  @Mixin.inject('success', 'before')
  stamp(info: CallbackInfo<[Record<string, unknown>]>) {
    info.args[0] = { ...info.args[0], stamped: true }
  }

  hello() { return 'new method' } // no decorator: added to the class
}

export const stampPlugin = Plugin.create({ name: 'stamp' }).mixin(Stamp)
```

The same without decorators:

```ts
import { Mixin, Plugin } from '@asterflow/plugin'
import { AsterResponse } from '@asterflow/response'

export const stampPlugin = Plugin.create({ name: 'stamp' }).mixin(
  Mixin.into(AsterResponse)
    .around('success', function (proceed, data) { return proceed(data) })
    .add({ hello() { return 'new method' } })
)
```

| Operation | Effect |
| --- | --- |
| `overwrite(method, fn)` | Replaces the method. The highest priority wins; equal priorities throw on `listen()`. |
| `around(method, fn)` | `fn(proceed, ...args)` wraps the call. Higher priority is the outer layer. |
| `inject(method, 'before', fn)` | Runs first, higher priority before. It may change `info.args` or stop the call with `info.cancel(value)`. |
| `inject(method, 'after', fn)` | Runs after, higher priority last. It may replace `info.returnValue`. |
| `accessor(property, field)` | Exposes a field (TypeScript `private` and `protected` included, not `#private`) under another, unused name. |
| `add(members)` | Adds members. A name that already exists throws (use `overwrite`). |

- The priority of a mixin is `Mixin.into(Class, { priority })` or `@Mixin.target(Class, { priority })`, 1000 by default. With equal priorities, the mixin registered first is the outer `around` layer, runs first in `before` and last in `after`.
- An `inject` callback may be async only on a method that returns a promise. It is awaited: a rejection or a `cancel()` after an `await` keeps the original from running. On a synchronous method it is an error: `after` throws a `TypeError`, and `before` logs it and rejects the promise the caller gets instead of the value. A `cancel()` there cannot be told from a valid one: the caller gets a promise and no error. A method that returns a promise without being declared `async` counts as synchronous until it returns the first one, and as asynchronous after it: one that returns a promise only sometimes is not supported here. Use `around` there.
- `Mixin.context(this, plugin)` inside a mixin method returns the context of the plugin in the app that owns the object.
- TypeScript does not see the added members: declare them with `declare module`, as in the chain method above.
- Decorators are the standard ones (TypeScript 5, without `experimentalDecorators`).
- A plugin loaded as CommonJS works in an ESM app, and the opposite, for mixins of `AsterRequest` and `AsterResponse`. Mixins of `Adapter`, `AsterFlowInstance` and `Logger` need the plugin and the app in the same module format.

### The same plugin twice

Using a plugin twice registers its mixins twice, which throws `MixinConflictError`. With `once: true` the mixin is applied once per app:

```ts
import { Mixin } from '@asterflow/plugin'
import { AsterResponse } from '@asterflow/response'

export const extra = Mixin.into(AsterResponse, { once: true }).add({ extra() { return true } })
```

## Optional dependency on another plugin

`.optionalDependency(other, { requiresWhenAbsent: ['secrets'] })` makes a key mandatory when `other` is not registered. The check runs on `listen()`, so declare the key as optional:

```ts
import { Plugin } from '@asterflow/plugin'

export const visits = Plugin.create({ name: 'visits' })
  .config<{ secrets?: string[] }>({})
  .optionalDependency('cookie', { requiresWhenAbsent: ['secrets'] })
// PluginConfigError: Plugin "visits" requires "secrets" when plugin "cookie" is not registered
```

## Public surface

The exports tagged `@internal` (`HookRunner`, `ClassRegistry`, `ResolvedPlugin`, `mergeDefined`) are for the official packages and may change in any release. Everything else follows SemVer.

## 🔗 Related Packages

- [asterflow](https://www.npmjs.com/package/asterflow) - the core framework, which registers plugins with `app.use()`.
- [@asterflow/router](https://www.npmjs.com/package/@asterflow/router) - `RouteInspector`, for plugins that work with routes.
- [@asterflow/multipart](https://www.npmjs.com/package/@asterflow/multipart) - an official plugin built with mixins.

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).
