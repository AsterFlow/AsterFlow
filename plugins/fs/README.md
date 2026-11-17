<div align="center">

# @asterflow/fs

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=plugins%2Ffs&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/fs?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> File-based routing for AsterFlow - dynamic (scan a directory at startup) or static (a pre-generated manifest, bundler-safe) - registered as a plugin.

## 📦 Installation

```bash
bun install @asterflow/fs
```

`fsRoutingPlugin` supports two mutually exclusive modes, picked automatically from which config key you pass:

**Dynamic** - point it at a directory, no codegen step required. Simplest for dev/unbundled runs (`bun run src/index.ts`), but the `import()` path is fully computed at runtime, so a bundler can't trace it - don't use this for a bundled/production build.

```ts
import { AsterFlow } from 'asterflow'
import { fsRoutingPlugin } from '@asterflow/fs'

const app = new AsterFlow()
  .use(fsRoutingPlugin, { path: './src/routes' })
```

**Static** - a pre-generated manifest of literal imports, safe for bundling. Generate it once (via `asterflow generate`, `--watch`, or `generateRouteManifest` in a build script) and import it for its side effect: the manifest registers itself in `globalThis.__ASTERFLOW_ROUTES__`, so the plugin picks it up with no config at all.

```ts
import { AsterFlow } from 'asterflow'
import { fsRoutingPlugin } from '@asterflow/fs'
import './routes.gen'

const app = new AsterFlow()
  .use(fsRoutingPlugin)
```

Passing `routes` explicitly still works (it takes precedence over the global), and passing both `routes` and `path` is ambiguous - the plugin logs a warning and uses `path`.

### ✨ Features

- **Two loading modes, one plugin**: `path` scans and `import()`s the directory at `beforeInitialize` (via `loadRoutesFromDir`) - no manifest file needed. A generated manifest registers itself in `globalThis.__ASTERFLOW_ROUTES__`, which the plugin reads when no `routes`/`path` is given.
- **Static manifest generation**: `generateRouteManifest` walks a routes directory once and writes a file with one literal `import` per route plus a default-exported array, so a bundler can follow it - unlike a fully-dynamic `import(path)`, which bundlers can't resolve at all.
- **File-to-URL conventions** (both modes): `index.ts` becomes `/`, `users/index.ts` becomes `/users`, and a `$`-prefixed segment like `$id.ts` becomes a `:id` param.
- **Route groups**: a folder wrapped in parentheses - `(protected)` - is organizational only and never shows up in the URL, so `(protected)/users/me.ts` is served at `/users/me`.
- **Auto path assignment**: any route whose `default export` has no explicit `path` (or `prefix`, for a `Router`) gets one assigned from its file location.
- **Safe registration**: `fsRoutingPlugin` registers every resolved route with `instance.controller(route)` on `beforeInitialize`, and skips (with a warning) any entry that isn't a `Method`/`Router` instance instead of throwing.
- **Only real routes are manifested**: files without a `default export` are skipped by `generateRouteManifest` (with a warning), so helpers and scratch files under `routes/` don't break the build.

## ❓ How to Use

For a static manifest, generate it ahead of time, usually via the `asterflow generate` CLI command, or by calling the generator directly from a build script:

```ts
import { generateRouteManifest } from '@asterflow/fs'

await generateRouteManifest({
  routesDir: './src/routes',
  outFile: './src/routes.gen.ts'
})
```

Route files just export a `Method` or `Router` - the `path` is filled in from the file's location (whichever mode you use), so `src/routes/users/$id.ts` becomes `/users/:id`:

```ts
// src/routes/users/$id.ts
import { Method } from '@asterflow/router'

export default Method.type(Method.GET)
  .handler(({ url, response }) => response.success({
    message: 'User loaded',
    data: { id: url.getParams().id }
  }))
```

### Route groups

A folder wrapped in parentheses is a route group: it organizes the files without changing the URL, exactly like Next.js.

```
src/routes/
├── (public)/
│   ├── index.ts            -> GET  /
│   └── auth/
│       └── login.ts        -> POST /auth/login
└── (protected)/
    └── users/
        └── me.ts           -> GET  /users/me
```

The group segment is dropped when the URL is derived from the file, and it is also ignored in explicit paths - `new Router({ path: '/(protected)/users' })` is served at `/users`.

Keep in mind that two groups can produce the same URL (`(public)/users/index.ts` and `(admin)/users/index.ts` both map to `/users`) - the last one registered wins, so give each group a distinct path.

### Routers and file-derived prefixes

A `Router`'s `path` is optional: with this plugin the prefix is derived from the file that declares it, so a group can share one router (and its middlewares) across the files inside it.

```ts
// src/routes/(protected)/index.ts
import { Router } from '@asterflow/router'
import { requireAuth } from '../../plugins/security'

export const shielded = new Router({
  use: [requireAuth],   // every route of the group inherits this middleware
})

export default shielded
```

```ts
// src/routes/(protected)/users/me.ts
import { Method } from '@asterflow/router'
import { shielded } from '../index'

export default shielded.type(Method.GET)
  .handler(({ user, response }) => {
    return response.success({ message: 'Profile loaded', data: { user } })
  })
```

`group.type(...)` leaves the path empty on purpose - the plugin fills it from the file's location (`src/routes/(protected)/users/me.ts` -> `/users/me`). Without this plugin there is no file to read the path from, so a route without a declared path is refused at startup: the app logs a warning and the route is not registered.

The generated manifest keeps the concrete type of every route, so the exported array is a readonly tuple of the real route types instead of a widened `AnyRouter[]`:

```ts
const routes = [Route0, Route1] as const
globalThis.__ASTERFLOW_ROUTES__ = routes
export default routes
```

## 🔗 Related Packages

- [@asterflow/plugin](https://www.npmjs.com/package/@asterflow/plugin) - builds `fsRoutingPlugin` via `Plugin.create()`.
- [@asterflow/router](https://www.npmjs.com/package/@asterflow/router) - provides the `Method`/`Router` classes that route files export and that the plugin registers.
- Depended on by `@asterflow/cli` - its `generate` command calls this package's `generateRouteManifest` to produce the route manifest.

## 📄 License

This project is licensed under the [MIT License](../../LICENSE).
