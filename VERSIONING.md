# Versioning

Every published package in this repo (`asterflow`, everything under `packages/*`, everything under `plugins/*`) is versioned in **lockstep**: they all share the same `X.Y.Z` and move together, one release at a time, even packages with no code changes in that release. One version number across the whole monorepo makes compatibility trivial to reason about - "everything at 2.x works with everything else at 2.x" - instead of having to cross-reference which version of `@asterflow/router` a given version of `@asterflow/fs` actually needs.

The X/Y/Z digits still follow SemVer, with one adjustment for a heavily-generic TypeScript codebase: a **type-only** breaking change is treated the same as a new feature, not the same as a runtime break. Since every release moves every package, what decides X vs Y vs Z for a given release is the single most severe change across ALL packages in it - one package with a runtime break makes it a major release for everyone, even packages that didn't change at all.

- **X (major)** - a breaking **runtime** change. A removed or renamed export, a call signature that changed at the value level, different observable behavior. Existing code that compiled against the old version can now throw, misbehave, or fail to compile because an argument's shape changed.
  - Example: changing `new Method({ path, method: 'post', handler })` to `new Method({ path }).type('post').handler(fn)`. Anything calling the old shape breaks. **Major.**
- **Y (minor)** - either of two things:
  - A **type-level** break that doesn't change runtime behavior - generics reshuffled, a type renamed or restructured, something that stops typechecking but would still run the same way if you silenced the error.
  - A new backward-compatible feature or export - the standard SemVer meaning of "minor."
  - Example: collapsing `Method`'s and `Router`'s many generic parameters into a single `Props` object type. Nothing about how a route runs changed, but code that referenced the old generic positions directly no longer typechecks. **Minor.**
- **Z (patch)** - a pure fix or internal change with zero API/type surface impact. Bug fixes, internal refactors, doc updates, build changes. Nothing a consumer's code or types would ever need to change for.

When in doubt, round up: if a change could plausibly break someone's build, it's at least a minor; if it could break something at runtime, it's a major.

## Prereleases

A major version goes through `-beta.N` and `-rc.N` before it is final. Both are published to the npm dist-tag `next`, never to `latest`.

- **beta**: the API can still change between two betas. Each change is in the changelog.
- **rc**: the API is frozen. Only fixes go in, and an rc without new problems becomes the final version.

## Ranges between packages

In the repository, an internal dependency is written `workspace:*`. (A path such as `workspace:../router` does not match a prerelease in Bun, so `bun install` would fail.) The build replaces it by a caret range of the version being published, `^X.Y.Z`: a package does not need to be published again because one of its AsterFlow dependencies got a compatible release. `^3.0.0-beta.0` accepts the next betas, the release candidates and 3.x.

How to publish a version is in [docs/releasing.md](docs/releasing.md).
