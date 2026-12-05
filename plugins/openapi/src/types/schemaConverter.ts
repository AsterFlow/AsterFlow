import type { JsonSchema, SchemaConvertHook } from './openapi'

/** Options of `SchemaConverter`. */
export interface SchemaConverterOptions {
  /** Tried before the built-in converters; `undefined` falls back to the built-in one. */
  custom?: SchemaConvertHook
  /** Destination of the recursive schemas (`z.lazy`, getters), usually `components.schemas`. */
  components?: Record<string, JsonSchema>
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
