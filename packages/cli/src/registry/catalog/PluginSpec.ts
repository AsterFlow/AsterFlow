import { SECRET_PLACEHOLDER_PREFIX } from '../../generators/EnvGenerator'
import type { ExampleContext, ExampleSpec } from './ExampleSpec'
import type { EnvVarSpec, GeneratedFile, PluginCategory, PluginSpecOptions } from '../../types/catalog'

/**
 * `src/lib/env.ts` of the generated project: loads `.env` on Node and reads secrets, failing
 * early with a clear message when one is missing or still has the `.env.example` placeholder.
 */
const ENV_LIB = `// Imported first by src/index.ts, so .env is loaded before anything reads process.env.
// Bun loads .env by itself; Node does it here (20.12 or later). Variables already set win,
// and the file is optional: deployments can set real environment variables instead.
try {
  process.loadEnvFile('.env')
} catch {
  // no .env file
}

export const env = {
  require(name: string): string {
    const value = process.env[name]
    if (!value) throw new Error(\`\${name} is missing: copy .env.example to .env and set it, or set it in the environment\`)
    if (value.startsWith('${SECRET_PLACEHOLDER_PREFIX}')) throw new Error(\`\${name} still has the placeholder from .env.example: generate one with "openssl rand -hex 32"\`)
    return value
  }
}
`

/** Metadata of an official plugin, data-driven. */
export class PluginSpec {
  readonly id: string
  readonly packageName: string
  readonly importName: string
  readonly category: PluginCategory
  readonly description: string
  readonly order: number
  readonly requires: readonly string[]
  readonly suggests: readonly string[]
  readonly extraImports: readonly string[]
  readonly env: readonly EnvVarSpec[]
  readonly notes: readonly string[]
  readonly usageNote: string
  readonly examples: readonly ExampleSpec[]
  readonly #options: PluginSpecOptions

  constructor(options: PluginSpecOptions) {
    this.#options = options
    this.id = options.id
    this.packageName = options.packageName
    this.importName = options.importName
    this.category = options.category
    this.description = options.description
    this.order = options.order
    this.requires = options.requires ?? []
    this.suggests = options.suggests ?? []
    this.extraImports = options.extraImports ?? []
    this.env = options.env ?? []
    this.notes = options.notes ?? []
    this.usageNote = options.usageNote
    this.examples = options.examples ?? []
  }

  /** `.use(plugin)` / `.use(plugin, {...})`, without the leading `.`. */
  useCall(ctx: ExampleContext): string {
    const options = this.#options.options(ctx)
    return options ? `use(${this.importName}, ${options})` : `use(${this.importName})`
  }

  importLine(): string {
    return `import { ${[this.importName, ...this.extraImports].join(', ')} } from '${this.packageName}'`
  }

  /** Imports of the entry besides the plugin itself and `src/lib/env.ts`. */
  entryImports(ctx: ExampleContext): readonly string[] {
    return this.#options.entryImports?.(ctx) ?? []
  }

  files(ctx: ExampleContext): readonly GeneratedFile[] {
    return [...(this.env.length > 0 ? [{ path: 'src/lib/env.ts', content: ENV_LIB }] : []), ...this.#options.files?.(ctx) ?? []]
  }
}
