import type { StandardSchemaV1 } from '@standard-schema/spec'

/** The TypeBox schema fields read here. */
export interface SchemaNode {
  refines?: readonly ((value: unknown) => unknown)[]
  properties?: Record<string, SchemaNode>
  items?: SchemaNode | SchemaNode[]
  patternProperties?: Record<string, SchemaNode>
  anyOf?: SchemaNode[]
  allOf?: SchemaNode[]
  custom_error?: string
  format?: string
}

/** A schema failure as TypeBox reports it. */
export interface KfgError { type: number, path: string, message: string, schema: SchemaNode }

/** A schema of the `c` builder (`static` is its parsed output, type only). */
export interface KfgSchema { readonly static: unknown, readonly params: unknown[] }

/** A kfg schema that is also a Standard Schema, accepted by `.schema()`, `.query()` and `.params()`. */
export type StandardKfg<S extends KfgSchema> = S & StandardSchemaV1<unknown, S['static']>

/** Issue with the zod-like `code` that AsterFlow puts in its 422 bodies. */
export type KfgIssue = StandardSchemaV1.Issue & { code: string }
