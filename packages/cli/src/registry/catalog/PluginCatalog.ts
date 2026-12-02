import { EXAMPLES } from './examples'
import { ExampleContext, type ExampleSpec } from './ExampleSpec'
import type { PluginSpec } from './PluginSpec'
import { PLUGIN_SPECS } from './specs'
import type { AutoAddedPlugin, PluginCategory, Resolution } from '../../types/catalog'

export const CATEGORY_LABELS: Readonly<Record<PluginCategory, string>> = {
  routing: 'Routing',
  security: 'Security',
  state: 'State (cookies & sessions)',
  data: 'Data & uploads',
  docs: 'Docs & observability',
  realtime: 'Realtime',
  delivery: 'Delivery (static, proxy, compression)'
}

/** Data-driven registry of every official plugin. */
export class PluginCatalog {
  readonly #specs: ReadonlyMap<string, PluginSpec>

  constructor(specs: readonly PluginSpec[] = PLUGIN_SPECS) {
    this.#specs = new Map(specs.map((spec) => [spec.id, spec]))
  }

  get ids(): string[] {
    return [...this.#specs.keys()]
  }

  get(id: string): PluginSpec | undefined {
    return this.#specs.get(id)
  }

  all(): PluginSpec[] {
    return [...this.#specs.values()]
  }

  /** Groups by category (no `Map.groupBy`: engines node >= 20). */
  byCategory(): Array<[PluginCategory, PluginSpec[]]> {
    const groups = this.all().reduce<Map<PluginCategory, PluginSpec[]>>((acc, spec) => {
      acc.set(spec.category, [...(acc.get(spec.category) ?? []), spec])
      return acc
    }, new Map())
    return [...groups.entries()]
  }

  /** Resolves transitive dependencies and sorts by `.use(...)` weight. */
  resolve(ids: readonly string[]): Resolution {
    const unknown = [...new Set(ids.filter((id) => !this.#specs.has(id)))]
    const selected = new Set<string>()
    const added: AutoAddedPlugin[] = []
    const requested = new Set(ids)

    const visit = (id: string, requiredBy: string | null): void => {
      if (selected.has(id)) return
      const spec = this.#specs.get(id)
      if (!spec) return
      selected.add(id)
      if (requiredBy && !requested.has(id)) added.push({ id, requiredBy })
      for (const dependency of spec.requires) visit(dependency, id)
    }
    for (const id of ids) visit(id, null)

    const plugins = [...selected].map((id) => this.#specs.get(id)!).sort((a, b) => a.order - b.order)
    return { plugins, added, unknown }
  }

  /** Every known example (hello + those of each plugin). */
  allExamples(): ExampleSpec[] {
    return [EXAMPLES.hello, ...this.all().flatMap((spec) => spec.examples)]
  }

  /** Examples that can be generated for the selection. */
  examplesFor(ctx: ExampleContext): ExampleSpec[] {
    return this.allExamples().filter((example) => example.available(ctx))
  }

  /** Combination warnings: suggestions not selected. */
  recommendations(plugins: readonly PluginSpec[], ctx = new ExampleContext(plugins.map((spec) => spec.id))): string[] {
    return plugins.flatMap((spec) => spec.suggests
      .filter((id) => !ctx.has(id))
      .map((id) => `${spec.id} works best with ${id} (asterflow add ${id})`))
  }
}

export const pluginCatalog = new PluginCatalog()
