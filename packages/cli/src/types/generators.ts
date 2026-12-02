import type { PluginCatalog } from '../registry/catalog/PluginCatalog'
import type { AdapterDefinition } from './registry'

/** What the `ProjectWriter` did with a file. */
export type WriteOutcome = 'written' | 'unchanged' | 'example' | 'dry-run'

/** Result of writing a file through the `ProjectWriter`. */
export interface WriteResult {
  path: string
  outcome: WriteOutcome
}

/** Constructor options of `ProjectPlan`. */
export interface ProjectPlanOptions {
  adapter: AdapterDefinition
  /** Ids requested by the user (dependencies are resolved here). */
  pluginIds: readonly string[]
  /**
   * Which examples to generate: `true` = every available one, `false` = none,
   * list = only these ids (`--routes`).
   */
  examples?: boolean | readonly string[]
  /** Plugins already in the project (`add` mode): they join the context, not the generation. */
  existingPluginIds?: readonly string[]
  catalog?: PluginCatalog
}

/** Options of the `ProjectWriter`. */
export interface ProjectWriterOptions {
  /** Overwrites existing files (default `true`); `false` writes `<file>.example` when different. */
  overwrite?: boolean
  /** Only simulates the writing, without touching the disk (default `false`). */
  dryRun?: boolean
}
