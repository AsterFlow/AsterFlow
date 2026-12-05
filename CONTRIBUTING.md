# Contributing

You need [Bun](https://bun.sh) (the version in `packageManager` of `package.json`) and Node 20 or later. Some tests start a real Node process.

```bash
bun install
bun test test/logic
```

| Folder | Content |
|---|---|
| `core/` | The `asterflow` package |
| `packages/` | Router, request, response, adapter, plugin and the CLI |
| `plugins/` | Official plugins |
| `test/` | Runtime tests (`test/logic/`), type tests (`test/types/`), shared helpers and fixtures |
| `benchmark/` | [Performance suites](benchmark/README.md) |
| `dev/` | Private tools of the tests and benchmarks, never published (`trace` times the requests of an app) |
| `scripts/` | Build, release and repository checks |

## Before a pull request

CI runs the commands below, and `bun run check:all` runs all of them.

| Command | Checks |
|---|---|
| `bun run check:types` | Source, tests and type tests |
| `bun run lint` | ESLint, without changing files (`lint:fix` changes them) |
| `bun run check:unused` | Unused files and exports, unused and undeclared dependencies |
| `bun run check:coverage` | The whole suite. Every source file needs 100% of its lines covered |
| `bun run check:packages` | Builds the packages and checks them with publint and Are The Types Wrong |
| `bun run check:install` | Rehearses a release, installs it with npm in an empty project and uses it |
| `bun run check:docs` | Compiles and runs the examples of the documentation |

## Rules

- Everything in the repository is in English: code, comments, test names, messages and documentation.
- Name test files after the behavior they test. Each test must pass alone and in any order (`bun run test:random`).
- Create temporary folders in tests with `tempDir()` of `test/helpers/temp-dir.ts`, which removes them.
- A package may only use what is in its `dependencies` or `peerDependencies`, types included. The build fails otherwise. Write internal ranges as `workspace:*`.
- Public classes and functions have JSDoc.

Versions are explained in [VERSIONING.md](VERSIONING.md) and publishing in [docs/releasing.md](docs/releasing.md).
