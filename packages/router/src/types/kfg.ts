/*
 * Apart from `schema.ts`, whose declarations are public: `kfg` is an optional peer, and a
 * public declaration that imports it breaks the applications that do not install it.
 */

/** The `kfg` package, as installed by the application. */
export type KfgModule = typeof import('kfg')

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
