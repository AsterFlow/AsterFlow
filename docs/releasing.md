# Release process

[VERSIONING.md](../VERSIONING.md) says which version number a change needs. This page says how the packages reach npm.

## Order

1. Publish the external libraries first: `url-ast` and `reminist`, at the versions the manifests ask for. The release stops if npm cannot resolve one of them.
2. Publish the AsterFlow packages. They always go out together, with the same version, dependencies first.
3. Create the GitHub release from the section of [CHANGELOG.md](../CHANGELOG.md).

## Dist-tags

| Version | npm tag | Installed with |
| --- | --- | --- |
| `3.0.0-beta.0`, `3.0.0-rc.1` | `next` | `bun add asterflow@next` |
| `3.0.0` | `latest` | `bun add asterflow` |

A prerelease is never published as `latest`, so it does not reach who did not ask for it.

## Checks

```bash
bun run check:all
```

CI runs the same checks on every pull request, and the publish workflow runs them again before it publishes. `bun run check:install` is the rehearsal of a release. It publishes the built packages to a registry in memory, makes one publish fail in the middle, resumes, installs the result with npm in an empty project, and calls it on Node and Bun.

While `reminist` or `url-ast` is not on npm yet, add a local checkout: `bun run scripts/smoke-packages.ts --with ../Reminist --with ../url-ast`.

## First publication

npm configures trusted publishing on a package that exists, so a new name needs one manual publish. Do this once, before the first release that has new packages. It needs npm 11.15 or later and an owner account of the `@asterflow` scope with two-factor authentication.

1. In GitHub, create the environment `npm-publish` (Settings > Environments) and choose who may approve it.
2. Run `npm login`, then `bun run scripts/bootstrap-packages.ts` (`--help` explains the options). It lists the packages that npm does not have and prints the commands, without running them.
3. Run `bun run scripts/bootstrap-packages.ts --yes`. For each missing package it publishes an empty `0.0.0-bootstrap.0`, deprecates it, and makes `publish.yml` its trusted publisher. npm asks for the one-time password. If it stops, run it again: what is on npm is skipped. Commands that failed after the publish are listed at the end and have to be run by hand.
4. Check that the packages that were already on npm trust the workflow too: `npm trust list <package>`. Add a missing one with `npm trust github <package> --repo AsterFlow/AsterFlow --file publish.yml --env npm-publish --allow-publish`.

npm points `latest` at the first version of a package, so until the first final release `bun add @asterflow/<new package>` gets the deprecated placeholder. Documentation of a beta must say `@next`.

## Publishing

Run the *Publish to npm* workflow. It starts with `dry_run` on: look at the plan, then run it again with `dry_run` off. The same command works locally:

```bash
bun run publish --dry-run                       # checks, builds and packs; publishes nothing
bun run publish                                 # publishes the version in the manifests
bun run publish --bump prerelease               # 3.0.0-beta.0 -> 3.0.0-beta.1
bun run publish --bump prerelease --preid rc    # 3.0.0-beta.1 -> 3.0.0-rc.0
bun run publish --bump major                    # 3.0.0-rc.0 -> 3.0.0
bun run publish --bump premajor --preid beta    # 3.0.0 -> 4.0.0-beta.0
```

Before anything goes out, the release stops if a package is new to npm, if an external dependency cannot be resolved there, or if a prerelease would go to `latest`. Then the version is committed, tagged (one `<package>@<version>` tag per package) and pushed, and only after that the first package is published.

## When a release stops halfway

What was published works, because dependencies go first. Fix the cause and run the workflow again with `bump: none`: the packages that are already on npm are skipped. Do not bump again.

## Undoing a release

A published version cannot be replaced. Publish a fix as the next version and deprecate the bad one:

```bash
npm deprecate asterflow@3.0.0-beta.1 "Broken, use 3.0.0-beta.2"
```

To send new installs back to the previous version, move the tag of every package: `npm dist-tag add <package>@<previous version> next`.
