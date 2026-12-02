import { existsSync, readdirSync, writeFileSync } from 'fs'
import { basename, join } from 'path'
import { RUNTIME_FIELDS, readManifest, repoRoot, type PackageManifest } from '../utils'

export interface WorkspacePackage {
  name: string
  /** Folder name, which is also the name of its folder in `publish/`. */
  folder: string
  /** Path relative to the repository root, e.g. `plugins/cors`. */
  path: string
  manifest: PackageManifest
}

/** The publishable packages of the monorepo: `core`, `packages/*` and `plugins/*`. */
export class Workspace {
  readonly packages: WorkspacePackage[]

  constructor(readonly root = repoRoot) {
    const groups = ['packages', 'plugins'].flatMap((group) =>
      existsSync(join(root, group)) ? readdirSync(join(root, group)).map((entry) => `${group}/${entry}`) : []
    )
    const found = ['core', ...groups]
      .filter((path) => existsSync(join(root, path, 'package.json')))
      .map((path) => ({ path, folder: basename(path), manifest: readManifest(join(root, path)) }))
      .filter(({ manifest }) => !manifest.private)
      .map((entry) => ({ ...entry, name: entry.manifest.name }))

    this.packages = Workspace.sort(found)
  }

  /**
   * Finds a package by npm name (`@asterflow/fs`), folder (`fs`) or path (`plugins/fs`).
   *
   * @throws When nothing matches; the message lists every package.
   */
  find(query: string): WorkspacePackage {
    const wanted = query.replace(/\/$/, '')
    const found = this.packages.find(({ name, folder, path }) => [name, folder, path].includes(wanted))
    if (!found) throw new Error(`Package "${query}" not found. Available: ${this.packages.map(({ name }) => name).join(', ')}`)
    return found
  }

  /**
   * The version shared by every package.
   *
   * @throws When the packages are not in lockstep; the message lists who has which version.
   */
  get version(): string {
    const groups = Map.groupBy(this.packages, ({ manifest }) => manifest.version)
    if (groups.size === 1) return this.packages[0]!.manifest.version
    const list = [...groups].map(([version, packages]) => `  ${version}: ${packages.map(({ name }) => name).join(', ')}`)
    throw new Error(`Every package must have the same version (see VERSIONING.md), but found:\n${list.join('\n')}`)
  }

  /** Writes `version` to the manifest of every package. */
  setVersion(version: string): void {
    for (const { path, manifest } of this.packages) {
      manifest.version = version
      writeFileSync(join(this.root, path, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    }
  }

  /**
   * Orders packages so that each one comes after its `dependencies`. Peers come first
   * too when possible: a peer may close a cycle (`asterflow` depends on
   * `@asterflow/plugin`, whose types name `asterflow`), a dependency may not.
   *
   * @throws When the `dependencies` form a cycle.
   */
  static sort(packages: readonly WorkspacePackage[]): WorkspacePackage[] {
    const pending = new Map(packages.toSorted((a, b) => a.name.localeCompare(b.name)).map((entry) => [entry.name, entry]))
    const waitsFor = (entry: WorkspacePackage, field: typeof RUNTIME_FIELDS[number]): WorkspacePackage[] =>
      Object.keys(entry.manifest[field] ?? {}).flatMap((name) => pending.get(name) ?? [])
    const needs = (entry: WorkspacePackage, target: WorkspacePackage, seen = new Set<WorkspacePackage>()): boolean => {
      if (entry === target) return true
      if (seen.has(entry)) return false
      seen.add(entry)
      return waitsFor(entry, 'dependencies').some((dependency) => needs(dependency, target, seen))
    }

    const sorted: WorkspacePackage[] = []
    while (pending.size > 0) {
      const ready = [...pending.values()].filter((entry) => waitsFor(entry, 'dependencies').length === 0)
      const next = ready.find((entry) => waitsFor(entry, 'peerDependencies').every((peer) => needs(peer, entry))) ?? ready[0]
      if (!next) throw new Error(`The dependencies of these packages form a cycle: ${[...pending.keys()].join(', ')}`)
      pending.delete(next.name)
      sorted.push(next)
    }
    return sorted
  }
}
