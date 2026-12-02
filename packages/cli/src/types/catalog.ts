import type { ExampleContext, ExampleSpec } from '../registry/catalog/ExampleSpec'
import type { PluginSpec } from '../registry/catalog/PluginSpec'

/** Category of a plugin in the catalog (groups the `asterflow list`/`init` listing). */
export type PluginCategory = 'routing' | 'security' | 'state' | 'data' | 'docs' | 'realtime' | 'delivery'

/** Environment variable required by a plugin, written to `.env`/`.env.example`. */
export interface EnvVarSpec {
  name: string
  description: string
  /** Secret: `.env` gets a random value; `.env.example` only a placeholder. */
  secret: boolean
  /** Example value (non-secrets) used in `.env.example` and `.env`. */
  example?: string
}

/** File generated in the project (content + path). */
export interface GeneratedFile {
  /** Path relative to the project root. */
  path: string
  content: string
}

/** Constructor options of `PluginSpec`. */
export interface PluginSpecOptions {
  id: string
  packageName: string
  importName: string
  category: PluginCategory
  description: string
  /** Weight in `.use(...)`: lower comes first. */
  order: number
  requires?: readonly string[]
  /** Suggestions shown to the user (not added by themselves). */
  suggests?: readonly string[]
  /** Options passed to `.use(plugin, <options>)`; `''` uses the defaults. */
  options(ctx: ExampleContext): string
  /** Extra named imports from the same package, e.g. `BearerStrategy`. */
  extraImports?: readonly string[]
  /** Additional imports of the entry, e.g. `import { jwt } from './lib/jwt'`. */
  entryImports?(ctx: ExampleContext): readonly string[]
  env?: readonly EnvVarSpec[]
  notes?: readonly string[]
  usageNote: string
  examples?: readonly ExampleSpec[]
  /** Support files (e.g. `public/index.html`, `src/lib/jwt.ts`). */
  files?(ctx: ExampleContext): readonly GeneratedFile[]
}

/** Plugin added automatically because another one depends on it. */
export interface AutoAddedPlugin {
  id: string
  requiredBy: string
}

/** Result of resolving plugin ids through `PluginCatalog`. */
export interface Resolution {
  /** Resolved plugins, in `.use(...)` order. */
  plugins: PluginSpec[]
  /** Dependencies added automatically. */
  added: AutoAddedPlugin[]
  unknown: string[]
}

/** HTTP verb of an example; becomes `.type(Method.<verb>)` in the generated route. */
export type ExampleVerb = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/** Constructor options of `ExampleSpec`. */
export interface ExampleSpecOptions {
  id: string
  /** Plugin that owns the example; `null` for the base example (hello). */
  plugin: string | null
  method: ExampleVerb
  urlPath: string
  /** Export name in no-fs mode (also the file name in src/examples/). */
  exportName: string
  summary: string
  /** Extra plugins required to generate this example. */
  needs?: readonly string[]
  /** npm packages (besides @asterflow/router, always included) imported by the example, e.g. `zod`. */
  dependencies?: readonly string[]
  render(ctx: ExampleContext): string
}
