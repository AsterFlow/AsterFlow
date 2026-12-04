/*
 * The schema types are structural on purpose: `zod` (3 and 4) and `kfg` are optional
 * peers, so the published declarations cannot import any of them, and matching two or
 * three members is much cheaper for TypeScript than relating the full library types.
 */

/** A zod 3 schema (`zod` 3.25 or `zod/v3`). */
export interface Zod3Schema {
  /** Parsed output (type only). */
  readonly _output: unknown
  readonly _def: object
  safeParse(value: unknown): unknown
}

/** A zod 4 schema (`zod` 4, `zod/v4` or `zod/v4-mini`). */
export interface Zod4Schema {
  /** zod 4 internals; `output` is the parsed output (type only). */
  readonly _zod: { readonly output: unknown }
  safeParse(value: unknown): unknown
}

/** A schema built with the `c` builder of `kfg` (a TypeBox schema). */
export interface KfgSchema {
  /** Parsed output (type only). */
  readonly static: unknown
  readonly params: unknown[]
}

/** Schema accepted by `.schema()`: zod 3, zod 4 or the `c` builder of `kfg`. */
export type AnySchema = Zod4Schema | Zod3Schema | KfgSchema

/** Library a schema was built with (`SchemaValidator.kind`). */
export type SchemaKind = 'zod3' | 'zod4' | 'kfg'

/** Parsed output of a schema (defaults and transforms applied). */
export type InferSchema<S> =
  S extends { readonly _zod: { readonly output: infer Output } } ? Output
    : S extends { readonly _output: infer Output, readonly _def: object } ? Output
      : S extends { readonly static: infer Output, readonly params: unknown[] } ? Output
        : never

/** One validation failure, the same shape for every schema library. */
export interface SchemaIssue {
  /** Where the value failed: object keys and array indexes, empty for the root. */
  path: (string | number)[]
  /** Human-readable reason. It never contains the received value. */
  message: string
  /** Machine-readable reason (`invalid_type`, `too_small`, `custom`...). */
  code: string
}

/** Result of `SchemaValidator.validate`. */
export type SchemaResult<Output = unknown> =
  | { success: true, data: Output }
  | { success: false, issues: SchemaIssue[] }

/** Issue fields read from zod 3 and zod 4. */
export interface ZodIssue {
  code?: string
  message: string
  path: readonly PropertyKey[]
  /** Present in the zod 3 `invalid_enum_value` issue, whose default message repeats it. */
  received?: unknown
}

/** What the zod `safeParse` returns. */
export type ZodResult = { success: true, data: unknown } | { success: false, error: { issues: readonly ZodIssue[] } }
