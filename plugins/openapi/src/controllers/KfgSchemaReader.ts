import type { JsonSchema } from '../types/openapi'
import type { KfgNode } from '../types/schemaConverter'

/** JSON Schema keywords copied as they are; kfg metadata (`refines`, `custom_error`, `important`...) stays out. */
const KEYWORDS = [
  'type', 'title', 'description', 'format', 'pattern', 'minLength', 'maxLength', 'contentEncoding', 'contentMediaType',
  'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minItems', 'maxItems', 'uniqueItems',
  'minProperties', 'maxProperties', 'const', 'enum', 'examples', 'deprecated', 'readOnly', 'writeOnly', '$id', '$ref'
] as const

/** TypeBox types that have no JSON form, as the JSON the API exchanges. */
const EXTENDED_TYPES: Record<string, JsonSchema> = {
  Date: { type: 'string', format: 'date-time' },
  bigint: { type: 'integer', format: 'int64' },
  Uint8Array: { type: 'string', contentEncoding: 'base64' },
  undefined: { not: {} },
  void: {}
}

/**
 * Reads the schemas of the `c` builder of `kfg`. They are TypeBox schemas, already JSON Schema:
 * this only removes what is not JSON and writes `c.enum` as `enum`.
 */
export class KfgSchemaReader {
  /**
   * @param node - Schema built with `c`.
   * @param withDefault - Adds a default value as JSON (or leaves it out, with a warning).
   */
  static read(node: KfgNode, withDefault: (schema: JsonSchema, value: unknown) => JsonSchema): JsonSchema {
    const read = (child: KfgNode): JsonSchema => KfgSchemaReader.read(child, withDefault)
    const readAll = (children: Record<string, KfgNode>): Record<string, JsonSchema> =>
      Object.fromEntries(Object.entries(children).map(([key, child]) => [key, read(child)]))

    const extended = typeof node.type === 'string' ? EXTENDED_TYPES[node.type] : undefined
    const result: JsonSchema = {}
    for (const keyword of KEYWORDS) if (node[keyword] !== undefined) Object.assign(result, { [keyword]: structuredClone(node[keyword]) })
    if (extended) {
      delete result.type
      Object.assign(result, extended)
    }
    if (node.properties) {
      result.properties = readAll(node.properties)
      // A property with a default may be missing from the input.
      const required = (node.required ?? []).filter((key) => !KfgSchemaReader.hasDefault(node.properties?.[key]))
      if (required.length > 0) result.required = required
    }
    if (node.patternProperties) KfgSchemaReader.#record(result, readAll(node.patternProperties))
    if (node.additionalProperties !== undefined) result.additionalProperties = typeof node.additionalProperties === 'boolean' ? node.additionalProperties : read(node.additionalProperties)
    if (Array.isArray(node.items)) {
      result.prefixItems = node.items.map(read)
      result.items = false
    } else if (node.items) result.items = read(node.items)
    if (node.anyOf) KfgSchemaReader.#union(result, node.anyOf.map(read))
    if (node.allOf) result.allOf = node.allOf.map(read)
    if (node.not) result.not = read(node.not)
    // `c.createms()` defaults to the time the schema was created, which says nothing to a client.
    return node.default === undefined || node.createms ? result : withDefault(result, node.default)
  }

  static hasDefault(node: KfgNode | undefined): boolean {
    return node?.default !== undefined
  }

  /** `c.record(c.string(), V)` accepts any key: `additionalProperties`. Another key pattern is kept. */
  static #record(result: JsonSchema, patterns: Record<string, JsonSchema>): void {
    const { '^(.*)$': any, ...others } = patterns
    if (any) result.additionalProperties = any
    if (Object.keys(others).length > 0) result.patternProperties = others
  }

  /** A union of literals of one type (`c.enum`) becomes `enum`. */
  static #union(result: JsonSchema, options: JsonSchema[]): void {
    const type = options[0]?.type
    if (type !== undefined && options.every((option) => option.const !== undefined && option.type === type)) {
      Object.assign(result, { type, enum: options.map((option) => option.const) })
    } else result.anyOf = options
  }
}
