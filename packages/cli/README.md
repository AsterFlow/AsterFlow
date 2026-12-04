<div align="center">

# @asterflow/cli

![license-info](https://img.shields.io/github/license/AsterFlow/AsterFlow?style=for-the-badge&colorA=302D41&colorB=f9e2af&logoColor=f9e2af)
![stars-info](https://img.shields.io/github/stars/AsterFlow/AsterFlow?colorA=302D41&colorB=f9e2af&style=for-the-badge)
![last-commit](https://img.shields.io/github/last-commit/AsterFlow/AsterFlow?path=packages%2Fcli&style=for-the-badge&colorA=302D41&colorB=b4befe)

![bundle-size](https://img.shields.io/bundlejs/size/@asterflow/cli?style=for-the-badge&colorA=302D41&colorB=3ac97b)

</div>

> CLI for scaffolding AsterFlow projects, adding plugins, and generating the static fs-routing manifest.

## 📦 Installation

```bash
bunx @asterflow/cli@next init my-app     # AsterFlow 3.0 beta
npx @asterflow/cli@next init my-app      # a Node project with npm (Node 20.19, 22.12 or later)
```

The project uses the package manager that started the CLI. With npm, pnpm or yarn the default adapter is `node`, and neither `init` nor the project needs Bun. With `bunx` it is `bun`.

`next` is the dist-tag of the beta; `latest` still installs AsterFlow 2.x. A prerelease CLI scaffolds and adds prerelease packages, and a stable CLI adds stable ones. The package is a command: it has no importable API.

### ✨ Features

- **Pick your plugins at `init`**: an interactive multi-select of all 15 official plugins, grouped by category (routing, security, state, data, docs, realtime, delivery), or `--plugins a,b,c` for CI/agents.
- **Dependencies resolved for you**: `auth` pulls in `jwt` + `cookie`, `session`/`csrf` pull in `cookie`; the CLI says what it added and why, and registers plugins in a safe order (`cors` first, `cookie` before `session`/`csrf`, `jwt` before `auth`, `compression` last).
- **Working example routes, generated for the selection**: every plugin with route-level behaviour gets a minimal, typechecked example. Examples adapt to each other: with `openapi` they are all documented automatically (no `.openapi()` call needed; only `/pets` uses it to enrich with a summary/tags/response schema), with `rate-limit` the login gets a stricter limit, with `csrf` the token login opts out with `.csrf(false)` and uploads note the `X-CSRF-Token` header.
- **Both routing modes**: with `@asterflow/fs` examples are files under `src/routes/`, one `<path>/index.ts` per route (`/upload` -> `src/routes/upload/index.ts`). `init` runs `asterflow generate` once, and `predev`/`prebuild` keep the manifest fresh. Without `fs` the examples go to `src/examples/` and are registered in `src/index.ts`.
- **Secrets never hardcoded**: secrets are read through a generated `src/lib/env.ts` (`env.require('JWT_SECRET')`), which stops the startup with a clear error when one is missing or still is the `change-me...` placeholder of `.env.example`. `init` writes `.env.example` (placeholders, committed) and `.env` (random development secrets, git-ignored), and the generated README documents each variable.
- **Every runtime loads `.env`**: Bun loads it by itself; on Node, `src/lib/env.ts` calls `process.loadEnvFile` (Node 20.12 or later) when the file exists. In production set the variables in the environment: they win over the file, and the file is optional.
- **Stable entry shape**: see [Entry shape](#entry-shape).
- **Idempotent `add`**: adds packages, example routes, support files and missing env keys to an existing project. It never overwrites your files - a changed file gets a `<file>.example` next to it - and running it twice changes nothing.
- **Non-interactive when it needs to be**: any `--flag`, CI, or `--yes` skips prompting and fills in documented defaults.
- **Empty-directory check**, and **static route manifest generation** (`generate`, with `--watch`) for `@asterflow/fs`.


### Route style

Every generated example starts with `new Method()` and picks the verb with `.type()`:

```ts
export default new Method()
  .type(Method.POST)
  .multipart({ avatar: { required: true } })
  .handler(({ request, response }) => response.success({ message: 'ok', data: {} }))
```

- With `@asterflow/fs` the route declares **no path**: it comes from the file (`src/routes/upload/index.ts` -> `/upload`, `$room` -> `:room`).
- Without fs the path goes in the constructor, `new Method({ path: '/upload' }).type(Method.POST)`, and the entry registers it with `.controller(upload)`.
- With `@asterflow/openapi` on the instance every route shows up in `/openapi.json` automatically; no `.openapi()` call is generated. Call `.openapi({ summary, tags, responses, hide })` only to enrich a route (the `/pets` example does).

### Entry shape

`src/index.ts` is one idiomatic chain: `export default new AsterFlow({ driver }).use(a).use(b)....controller(x).listen(...)`. Plugins come in dependency order (`cookie` before `session`, `jwt` before `auth`), then one `.controller(...)` per example (none in `fs` mode, where `import './routes.gen'` registers the routes). Multi-line plugin options are indented inside the chain. Core flattens the app `Def` in `WithExtension`/`WithRoutes`, so even a chain with every plugin and example typechecks without TS2589; `test-d/cli-entry-depth.test-d.ts` guards that.

## ❓ How to Use

Scaffold a new project - interactively, or fully via flags:

```bash
bunx @asterflow/cli@next init my-app                                   # prompts: adapter, plugins, examples
bunx @asterflow/cli@next init my-app --adapter bun --plugins fs,auth,csrf,websocket --yes
bunx @asterflow/cli@next init my-app --plugins cors,helmet --no-examples --no-install
```

| `init` flag | Meaning |
| --- | --- |
| `--plugins <ids>` | Comma-separated plugin ids (see `asterflow list`). Dependencies are added automatically. Empty selection falls back to `fs,multipart`. |
| `--routes <ids>` | Only these example ids (e.g. `hello,login,me`), or `none`. |
| `--no-examples` | Do not generate example routes. |
| `--adapter <id>` | `bun` (default when Bun is the package manager), `node` (default otherwise), which runs on Node in development too (`tsx watch`). |
| `--yes` | Accept defaults for everything not given. |
| `--no-install` / `--no-git` | Skip dependency install / `git init`. |
| `--name <name>` | Package name; by default a valid name derived from the directory. |
| `--use-npm`, `--use-pnpm`, `--use-yarn`, `--use-bun` | Package manager. Without it: the one that started the CLI, then Bun if it is installed, then npm. |

If the project needs Bun and it is not on the `PATH`, `init` stops before writing anything. Pass `--adapter node --use-npm`, or `--no-install` to only write the files. When the install fails the files stay in place, the command to retry is printed and the exit code is 1. An existing `.gitignore` is kept and only receives the missing entries.

Manage an existing project:

```bash
asterflow add auth csrf              # comma- or space-separated; adds deps (router/zod too), examples, env keys
asterflow add rate-limit --dry-run   # show what would change
asterflow add helmet --no-examples --no-install
asterflow list                       # plugins by category, dependencies and example routes
asterflow list --json
asterflow generate --watch           # regenerate src/routes.gen.ts whenever src/routes/ changes
asterflow generate --check           # exit 1 when routes.gen.ts is missing or stale, without writing
```

Projects created by `init` do not commit `src/routes.gen.ts`: it is in `.gitignore`, and `predev` and `prebuild` write it. Their CI runs `asterflow generate` before a typecheck. `--check` is for a project that removes it from `.gitignore` and commits it.

`add` refuses a project whose `asterflow` range asks for another major version, because plugins only run on the core of their own major. It writes nothing and names the CLI version to use.

`add` installs every package with the version range of the CLI that runs it, never the bare name, so a beta project does not receive 2.x plugins. A failed install exits with 1. It creates `.env` with random secrets when `.gitignore` lists it, and otherwise tells you to.

`add` never rewrites your `src/index.ts`. It takes the adapter from the `start` script (`node` or `bun`). Without one of them it uses Node when the project depends on `express` or `fastify`, otherwise Bun. A project with either dependency also gets a warning with a link to the [migration guide](../../docs/migration/2.x-to-3.0.md), because 3.0 has no adapter for them. `add` prints the import and `.use(...)` lines to paste and writes a full reference entry for all plugins: `src/index.ts` if the project has none, otherwise `src/index.ts.example` to diff against. The packages it installs include everything the generated files import: `@asterflow/adapter` for the reference entry, `@asterflow/router` for the examples and the route manifest of `fs`, and `zod` for the examples that use it. When you add `rate-limit` or `csrf`, examples you already have are re-rendered for the new plugin and written as `<file>.example` copies (for example `.rateLimit(...)` added; `openapi` needs no copies since it documents every route by itself), so you can merge them by hand.

`add fs` also does what `init` does for the route manifest: it adds `@asterflow/cli` to the devDependencies, the `predev` and `prebuild` scripts, and the generated files to `.gitignore`. The printed lines include `import './routes.gen'`, which registers the routes. A `predev` or `prebuild` script you already have is kept, and the command to add to it is printed.

### Plugins and their examples

| Plugin | Category | Example routes | Env vars |
| --- | --- | --- | --- |
| `fs` | routing | - (switches examples to `src/routes/`) | - |
| `multipart` | data | `POST /upload` (`.multipart({...})`, `request.getFile`) | - |
| `cors` | security | `GET /public` (`.cors({ origin: '*' })` override) | `CORS_ORIGIN` |
| `helmet` | security | - (headers on every response) | - |
| `rate-limit` | security | `GET /limited` (3 per 10 s), `GET /health` (`.rateLimit(false)`) | - |
| `cookie` | state | `GET /cookies/set` (signed cookie), `GET /cookies/read` (`.cookies(zod)`) | `COOKIE_SECRET` |
| `session` | state | `GET /session/counter` (requires `cookie`) | - (uses the cookie secrets) |
| `csrf` | security | `GET /csrf/token`, `POST /csrf/submit` (protected; requires `cookie`) | `CSRF_SECRET` |
| `jwt` | security | `POST /auth/login` (signs with `src/lib/jwt.ts`), `GET /me` (`.jwt()`) | `JWT_SECRET` |
| `auth` | security | `GET /admin` (`.auth({ roles: ['admin'] })`; requires `jwt`, `cookie`) | - |
| `openapi` | docs | `GET /pets` + `/docs`, `/openapi.json`; documents every other example | - |
| `websocket` | realtime | `ws /ws/echo/:room` (`.ws({ schema, open, message })`) | - |
| `http-proxy` | delivery | `GET /proxy/example` (`.proxy({ target, rewrite })`) and `/upstream/*` | `PROXY_TARGET` |
| `static` | delivery | `public/index.html` served at `/static/` | - |
| `compression` | delivery | - (registered last) | - |

The login example accepts any password (`admin` as username gets the `admin` role): it is a demo, replace the credential check before shipping. The app listens on `PORT` (default 3333).

### Response types (experimental)

`asterflow generate --types` also writes `src/routes.types.gen.ts`: the JSON Schema of every response, read from the handler types with the TypeScript of your project (`typescript` is an optional peer). It is off by default, nothing imports the file for you, and its format may change in a minor release. `--check` covers it when both flags are given.

## 🔗 Related Packages

- [@asterflow/fs](https://www.npmjs.com/package/@asterflow/fs) - its `FsRoutes.generateManifest` powers the `generate` command.
- Every plugin in the table above - the CLI scaffolds with their public API.

## 📄 License

This project is licensed under the [MIT License](./LICENSE).
