import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { StaticDecode } from 'typebox'

/** A TypeBox 1.x schema: every TypeBox type has a `~kind`. */
type TypeBoxSchema = { readonly '~kind': string }

/**
 * Schema accepted by `.schema()`, `.query()` and `.params()`: any [Standard Schema](https://standardschema.dev)
 * (zod 3.24+, zod 4, valibot, arktype...) or a TypeBox 1.x schema.
 */
export type AnySchema = StandardSchemaV1 | TypeBoxSchema

/** Parsed output of a schema (defaults and transforms applied). */
export type InferSchema<S> = S extends { readonly '~standard': { readonly types?: infer Types } }
  ? NonNullable<Types> extends { readonly output: infer Output } ? Output : unknown
  : S extends TypeBoxSchema ? StaticDecode<S> : never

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

/** What `vendor` and `validate` find for one schema, cached per schema. */
export interface Resolved {
  vendor: string
  run(value: unknown): SchemaResult
}
