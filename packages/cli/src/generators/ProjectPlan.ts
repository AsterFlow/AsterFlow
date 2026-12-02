import { resolveAsterflowVersion } from '../helpers/npmVersion'
import { ExampleContext, type ExampleSpec } from '../registry/catalog/ExampleSpec'
import { pluginCatalog, type PluginCatalog } from '../registry/catalog/PluginCatalog'
import type { PluginSpec } from '../registry/catalog/PluginSpec'
import type { AutoAddedPlugin, EnvVarSpec, GeneratedFile } from '../types/catalog'
import type { ProjectPlanOptions } from '../types/generators'
import type { AdapterDefinition } from '../types/registry'

/** Everything the generators need, computed once. */
export class ProjectPlan {
  /** Versions of the external dependencies the examples import (same as the init package.json). */
  static readonly EXTERNAL_VERSIONS: Readonly<Record<string, string>> = { zod: '^3.25.67' }

  readonly adapter: AdapterDefinition
  /** New plugins of this run, in `.use(...)` order. */
  readonly plugins: PluginSpec[]
  readonly added: AutoAddedPlugin[]
  readonly unknown: string[]
  readonly ctx: ExampleContext
  readonly examples: ExampleSpec[]
  readonly catalog: PluginCatalog

  constructor(options: ProjectPlanOptions) {
    this.catalog = options.catalog ?? pluginCatalog
    this.adapter = options.adapter
    const addMode = options.existingPluginIds !== undefined
    const existing = options.existingPluginIds ?? []
    const resolution = this.catalog.resolve(options.pluginIds)
    this.plugins = resolution.plugins.filter((spec) => !existing.includes(spec.id))
    this.added = resolution.added.filter((entry) => !existing.includes(entry.id))
    this.unknown = resolution.unknown
    this.ctx = new ExampleContext([...existing, ...resolution.plugins.map((spec) => spec.id)])

    const own = new Set(this.plugins.map((spec) => spec.id))
    const wanted = options.examples ?? true
    // In `add`, only the examples of the new plugins (hello already exists in the project).
    const candidates = this.catalog.examplesFor(this.ctx).filter((example) => !addMode || (example.plugin !== null && own.has(example.plugin)))
    this.examples = wanted === true ? candidates : wanted === false ? [] : candidates.filter((example) => wanted.includes(example.id))
  }

  get usesFs(): boolean {
    return this.ctx.fs
  }

  get envVars(): EnvVarSpec[] {
    return this.plugins.flatMap((spec) => spec.env)
  }

  /** npm packages that the new files import besides the plugins, sorted. */
  get extraDependencies(): string[] {
    if (this.plugins.length === 0 && this.examples.length === 0) return []
    // The route manifest of fs imports the router even without examples.
    const usesRouter = this.examples.length > 0 || this.plugins.some((spec) => spec.id === 'fs')
    return [...new Set([
      '@asterflow/adapter',
      ...usesRouter ? ['@asterflow/router'] : [],
      ...this.examples.flatMap((example) => example.dependencies)
    ])].sort()
  }

  /** Versions of `extraDependencies`: @asterflow/* in lockstep, the rest from `EXTERNAL_VERSIONS`. */
  async extraDependencyVersions(): Promise<Record<string, string>> {
    const names = this.extraDependencies
    const versions = await Promise.all(names.map((name) => name.startsWith('@asterflow/')
      ? resolveAsterflowVersion(name)
      : Promise.resolve(ProjectPlan.EXTERNAL_VERSIONS[name] ?? 'latest')))
    return Object.fromEntries(names.map((name, index) => [name, versions[index]!]))
  }

  /** Files of the example routes + plugin support files (no repeated paths). */
  exampleFiles(): GeneratedFile[] {
    const files = [
      ...this.examples.map((example) => ({ path: example.file(this.ctx), content: example.render(this.ctx) })),
      ...this.plugins.flatMap((spec) => spec.files(this.ctx))
    ]
    return files.filter((file, index) => files.findIndex((other) => other.path === file.path) === index)
  }

  notes(): string[] {
    return [
      ...this.added.map((entry) => `Added ${entry.id} (required by ${entry.requiredBy})`),
      ...this.catalog.recommendations(this.plugins, this.ctx)
    ]
  }
}
