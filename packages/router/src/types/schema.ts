import type { StandardSchemaV1 } from '@standard-schema/spec'

/**
 * Schema libraries that are not Standard Schemas, keyed by name: `schema` is the type a route
 * accepts and `output` what `S` parses to. Empty by default; `import '@asterflow/router/typebox'`
 * adds TypeBox.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- augmentations read `S`
export interface Schemas<S = unknown> {}

/**
 * Schema accepted by `.schema()`, `.query()` and `.params()`: any [Standard Schema](https://standardschema.dev)
 * (zod 3.24+, zod 4, valibot, arktype...), and TypeBox once `@asterflow/router/typebox` is imported.
 */
export type AnySchema = StandardSchemaV1 | { [K in keyof Schemas]: Schemas[K] extends { schema: infer T } ? T : never }[keyof Schemas]

/** Parsed output of a schema (defaults and transforms applied). */
export type InferSchema<S> = S extends { readonly '~standard': { readonly types?: infer Types } }
  ? NonNullable<Types> extends { readonly output: infer Output } ? Output : unknown
  : { [K in keyof Schemas<S>]: Schemas<S>[K] extends { output: infer Output } ? Output : never }[keyof Schemas<S>]

/** Validates schemas of a library that is not a Standard Schema; see `register`. */
export interface SchemaAdapter {
  /** Name `vendor` returns for its schemas. */
  vendor: string
  /** @returns Whether `schema` belongs to this library. */
  test(schema: object): boolean
  /** Same contract as `validate`: never mutates `value`. */
  validate(schema: object, value: unknown): SchemaResult
}

/** One validation failure, the same shape for every schema library. */
export interface SchemaIssue {
  /** Where the value failed: object keys and array indexes, empty for the root. */
  path: (string | number)[]
  /** Human-readable reason. It never contains the received value. */
  message: string
  /** Machine-readable reason (`invalid_type`, `too_small`...), `custom` when the library gives none. */
  code: string
}

/** Result of `validate`. */
export type SchemaResult<Output = unknown> =
  | { success: true, data: Output }
  | { success: false, issues: SchemaIssue[] }
