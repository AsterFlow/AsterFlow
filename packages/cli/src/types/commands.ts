import type { PackageManager } from './packageManager'

/** Options of the `asterflow list` command. */
export interface ListOptions {
  json?: boolean
}

/** Options of the `asterflow init` command. */
export interface InitOptions {
  directory?: string
  name?: string
  adapter?: string
  /** Comma-separated plugin ids, e.g. "fs,multipart" - same style as `asterflow add`. */
  plugins?: string
  /** Comma-separated example ids, e.g. "hello,upload", or "none" - same style as `plugins`. */
  routes?: string
  /** `false` scaffolds no example route (`--no-examples`). */
  examples?: boolean
  install?: boolean
  git?: boolean
  packageManager?: PackageManager
  /** Accept defaults for anything not explicitly set, without prompting - even with zero other flags. */
  yes?: boolean
}

/** Options of the `asterflow generate` command. */
export interface GenerateOptions {
  directory?: string
  out?: string
  watch?: boolean
  /** `--types` (experimental) also writes the response types manifest (`routes.types.gen.ts`). */
  types?: boolean
  /** Compares the generated files with the existing ones without writing; exits with 1 when one is stale (CI). */
  check?: boolean
  /** Project tsconfig used by the `RouteTypeExtractor` (default: `tsconfig.json`). */
  tsconfig?: string
}

/** Options of the `asterflow add` command. */
export interface AddOptions {
  /** Plugin ids, comma- and/or space-separated, e.g. "cors,jwt" or "cors jwt". */
  names: string | string[]
  directory?: string
  /** `false` skips the example routes (`--no-examples`). */
  examples?: boolean
  /** Print what would change without writing anything. */
  dryRun?: boolean
  /** `false` only edits package.json (`--no-install`). */
  install?: boolean
}

/** Subset of `package.json` read/written by the `add` command. */
export interface PackageShape {
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  scripts?: Record<string, string>
}
