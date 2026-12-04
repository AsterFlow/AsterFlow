/**
 * JSON Schema (2020-12) emitted by the `RouteTypeExtractor`. Only the subset
 * the `SchemaWriter` produces; `$ref` points to `#/$defs/<Name>`.
 */
export interface JsonSchema {
  /** JSON type (`string`, `number`, `integer`, `boolean`, `null`, `object`, `array`). */
  type?: 'string' | 'number' | 'integer' | 'boolean' | 'null' | 'object' | 'array'
  /** Single allowed value (TS literal). */
  const?: string | number | boolean
  /** Allowed values (union of literals / TS enum). */
  enum?: readonly (string | number | boolean)[]
  /** Extra format (`date-time`, `binary`). */
  format?: 'date-time' | 'binary'
  /** Properties of an object. */
  properties?: Record<string, JsonSchema>
  /** Required properties (the `?` ones are left out). */
  required?: readonly string[]
  /** Schema of the dynamic keys (`Record`/index signature) or `false` for closed objects. */
  additionalProperties?: JsonSchema | false
  /** Schema of the items of an array (or `false` after `prefixItems` in a tuple). */
  items?: JsonSchema | false
  /** Positional items of a tuple. */
  prefixItems?: readonly JsonSchema[]
  /** Minimum number of items (tuples). */
  minItems?: number
  /** Alternatives (non-literal unions). */
  anyOf?: readonly JsonSchema[]
  /** `{ not: {} }` = no body (e.g. `noContent()`). */
  not?: JsonSchema
  /** Reference to `#/$defs/<Name>`. */
  $ref?: string
}

/** Responses of a route: `status -> body schema`. */
export type RouteTypeResponses = Record<string, JsonSchema>

/** A route (verb + path) with the responses derived from the handler type. */
export interface RouteTypeEntry {
  /** Lowercase verb (`get`, `post`, ...). */
  method: string
  /** Final path (`/pets/:id`), same key as `app.routes.list()`. */
  path: string
  /** File (relative to the root) that defines the route. No line number: moving code must not make the manifest stale. */
  source: string
  /** Dynamic path parameters (`:id` → `id`). */
  params: readonly string[]
  /** Responses per status (includes middleware short-circuits). */
  responses: RouteTypeResponses
}

/** Manifest written to `src/routes.types.gen.ts`. */
export interface RouteTypeManifest {
  /** Format version. */
  version: 1
  /** sha1 of the canonical JSON of `{ routes, $defs }`: only changes when the route types change. */
  hash: string
  /** Routes sorted by path and verb. */
  routes: RouteTypeEntry[]
  /** Named types referenced through `$ref`. */
  $defs: Record<string, JsonSchema>
}

/** Non-fatal extractor warning (skipped route, `any` body, `bigint`...). */
export interface TypegenDiagnostic {
  /** Short message. */
  message: string
  /** `file:line` relative to the root. */
  source: string
}

/** Options of `new RouteTypeExtractor(...)`. */
export interface RouteTypeExtractorOptions {
  /** Path of the project's `tsconfig.json`. */
  tsconfig: string
  /** Project root: only files inside it are scanned and become `$defs`. Default: the tsconfig directory. */
  root?: string
  /** Directory of the fs routes (the path comes from the file). Default: `<root>/src/routes`. */
  routesDir?: string
}

/** Result of `RouteTypeExtractor#run`. */
export interface RouteTypeExtractorResult<Program> {
  /** Program used (pass it back to `run(oldProgram)` in watch mode). */
  program: Program
  /** Generated manifest. */
  manifest: RouteTypeManifest
  /** Warnings (never throws). */
  diagnostics: TypegenDiagnostic[]
  /** Times in ms (`program` = creation + checker, `extract` = discovery + schemas). */
  timings: { program: number, extract: number }
}

/** Warning callback of the `SchemaWriter`. */
export type SchemaWarning = (message: string) => void

/** Final `$defs` of a `SchemaWriter` and the renamer of the provisional `$ref`s. */
export interface SchemaDefinitions {
  /** Named types, sorted by name (stable names, independent of the visit order). */
  defs: Record<string, JsonSchema>
  /** Copy of `schema` with the `$ref`s pointing to the final names. */
  rename: (schema: JsonSchema) => JsonSchema
}

/** Handle of `generate --watch`. */
export interface GenerateWatchHandle {
  /** Stops watching, drops a pending regeneration and waits for the one in progress. */
  close(): Promise<void>
}
