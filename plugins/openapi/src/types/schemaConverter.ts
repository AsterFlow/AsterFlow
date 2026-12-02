import type { AnySchema } from '@asterflow/router'
import type { JsonSchema, SchemaConvertHook } from './openapi'

/** Options of `SchemaConverter`. */
export interface SchemaConverterOptions {
  /** Tried before the built-in converters; `undefined` falls back to the built-in one. */
  custom?: SchemaConvertHook
  /** Destination of the recursive schemas (`z.lazy`, getters), usually `components.schemas`. */
  components?: Record<string, JsonSchema>
}

/** Check of `ZodString`/`ZodNumber` (`_def.checks`). */
export interface ZodCheck {
  kind: string
  value?: unknown
  regex?: RegExp
  version?: string
  inclusive?: boolean
}

/**
 * Structural view (duck typing) of the `_def` of a zod v3 schema: no
 * `zod` import. Each field is only read in the `case` of the `typeName` that has it.
 * zod 4 schemas are translated into this view by `Zod4Definition`.
 */
export interface ZodDef {
  typeName: string
  description?: string
  checks: ZodCheck[]
  value: unknown
  /** `undefined` in a zod 3 literal, which has a single `value`. */
  values: readonly unknown[] & Record<string, string | number>
  options: Iterable<unknown>
  left: unknown
  right: unknown
  keyType: AnySchema
  valueType: unknown
  innerType: unknown
  type: unknown
  schema: unknown
  in: unknown
  items: readonly unknown[]
  rest: unknown
  shape(): Record<string, unknown>
  catchall?: AnySchema
  unknownKeys: string
  defaultValue(): unknown
  getter(): unknown
  minLength: { value: number } | null
  maxLength: { value: number } | null
  exactLength: { value: number } | null
  minSize: { value: number } | null
  maxSize: { value: number } | null
  /** Only zod 4 (`z.set().size()`). */
  exactSize?: { value: number } | null
}

/** zod v3 schema seen structurally (only the `_def`). */
export interface ZodLike {
  _def: ZodDef
}

/** `_zod.def` of a zod 4 schema or check, seen structurally. */
export interface Zod4Def {
  type: string
  /** Name of the check, present in checks and in formats used as a schema (`z.email()`, `z.int()`). */
  check?: string
  checks?: readonly { _zod: { def: Zod4Def } }[]
  format?: string
  pattern?: RegExp
  prefix?: string
  suffix?: string
  includes?: string
  minimum?: number
  maximum?: number
  length?: number
  size?: number
  value?: unknown
  inclusive?: boolean
  values?: readonly unknown[]
  entries?: Record<string, string | number>
  shape?: Record<string, unknown>
  catchall?: AnySchema & Zod4Like
  element?: unknown
  valueType?: unknown
  innerType?: unknown
  discriminator?: string
  options?: readonly unknown[]
  defaultValue?: unknown
  in?: Zod4Like
  out?: Zod4Like
  getter?(): unknown
}

/** zod 4 schema seen structurally. */
export interface Zod4Like {
  _zod: { def: Zod4Def, pattern?: RegExp }
}

/** Schema of the `c` builder of `kfg`: JSON Schema plus kfg metadata. */
export interface KfgNode {
  [keyword: string]: unknown
  type?: string
  required?: string[]
  properties?: Record<string, KfgNode>
  patternProperties?: Record<string, KfgNode>
  additionalProperties?: boolean | KfgNode
  items?: KfgNode | KfgNode[]
  anyOf?: KfgNode[]
  allOf?: KfgNode[]
  not?: KfgNode
  /** `c.createms()`: the default is the creation time of the schema. */
  createms?: boolean
}

/** Schema being converted: it gets a component name when it turns out to contain itself. */
export interface RecursionState {
  name?: string
}
