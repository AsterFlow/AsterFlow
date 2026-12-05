import type { StandardSchemaV1 } from '@standard-schema/spec'

/**
 * Schema accepted by `.schema()`, `.query()` and `.params()`: any [Standard Schema](https://standardschema.dev)
 * (zod 3.24+, zod 4, valibot, arktype, or kfg through `@asterflow/kfg`).
 */
export type AnySchema = StandardSchemaV1

/** Parsed output of a schema (defaults and transforms applied). */
export type InferSchema<S> = S extends { readonly '~standard': { readonly types?: infer Types } }
  ? NonNullable<Types> extends { readonly output: infer Output } ? Output : unknown
  : never

/** One validation failure, the same shape for every schema library. */
export interface SchemaIssue {
  /** Where the value failed: object keys and array indexes, empty for the root. */
  path: (string | number)[]
  /** Human-readable reason. It never contains the received value. */
  message: string
  /** Machine-readable reason (`invalid_type`, `too_small`...), `custom` when the library gives none. */
  code: string
}

/** Result of `SchemaValidator.validate`. */
export type SchemaResult<Output = unknown> =
  | { success: true, data: Output }
  | { success: false, issues: SchemaIssue[] }
