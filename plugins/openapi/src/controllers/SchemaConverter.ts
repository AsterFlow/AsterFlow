import { vendor, validate, type AnySchema } from '@asterflow/router'
import type { JsonSchema, SchemaConvertHook } from '../types/openapi'
import type { RecursionState, SchemaConverterOptions, Zod4Like, ZodCheck, ZodDef, ZodLike } from '../types/schemaConverter'
import { Zod4Definition } from './Zod4Definition'

const STRING_FORMATS: Record<string, string> = {
  email: 'email',
  url: 'uri',
  uuid: 'uuid',
  datetime: 'date-time',
  date: 'date',
  time: 'time',
  duration: 'duration'
}

/**
 * Converts validation schemas (zod 3, zod 4 and TypeBox) into
 * JSON Schema 2020-12, the OpenAPI 3.1 dialect. The schema describes the input:
 * effects, transforms and pipes are documented as what they accept.
 */
export class SchemaConverter {
  readonly components: Record<string, JsonSchema>
  readonly #custom?: SchemaConvertHook
  readonly #warnings = new Set<string>()
  readonly #recursion = new Map<object, RecursionState>()
  #recursive = 0

  constructor({ custom, components = {} }: SchemaConverterOptions = {}) {
    this.#custom = custom
    this.components = components
  }

  /** Accumulated warnings (each message once). */
  get warnings(): string[] {
    return [...this.#warnings]
  }

  /** `true` for a supported validation schema, `false` for raw JSON Schema and anything else. */
  static isSchema(value: unknown): value is AnySchema {
    try {
      vendor(value)
      return true
    } catch {
      return false
    }
  }

  /**
   * A body or field is required when the schema rejects `undefined`. Validating runs user
   * code (preprocess, transform, async refine) that may throw: in that case the shape decides.
   */
  isRequired(schema: unknown): boolean {
    if (!SchemaConverter.isSchema(schema)) return true
    try {
      return !validate(schema, undefined).success
    } catch {
      const optional = SchemaConverter.#structurallyOptional(schema)
      if (optional === undefined) this.#warnings.add('Could not determine whether a schema is optional (it threw on `undefined`); assumed required')
      return optional !== true
    }
  }

  /** `true`/`false` by the schema shape; `undefined` when it cannot be known. */
  static #structurallyOptional(schema: unknown): boolean | undefined {
    const def = SchemaConverter.#definition(schema as AnySchema)
    switch (def.typeName) {
    case 'ZodOptional':
    case 'ZodDefault':
    case 'ZodCatch': return true
    case 'ZodEffects': return SchemaConverter.#structurallyOptional(def.schema)
    case 'ZodPipeline': return SchemaConverter.#structurallyOptional(def.in)
    default: return undefined
    }
  }

  /** Definition of a zod schema of either version. */
  static #definition(schema: AnySchema): ZodDef {
    return ('_zod' in schema ? Zod4Definition.read(schema as unknown as Zod4Like) : (schema as unknown as ZodLike)._def) as ZodDef
  }

  convert(schema: unknown): JsonSchema {
    const custom = this.#guard(() => this.#custom?.(schema), 'convertSchema threw; the schema is documented as `{}`')
    if (!custom) return {}
    // Copy: the hook may return a cached/shared object and the builder changes it (multipart).
    if (custom.value) return structuredClone(custom.value)
    if (!SchemaConverter.isSchema(schema)) return this.#unsupported('Unknown schema type; pass `convertSchema` to document it')
    if (vendor(schema) === 'typebox') return SchemaConverter.#typebox(schema) as JsonSchema
    const result = this.#zod(schema)
    // `z.describe()` of zod 4 writes to a registry that the `description` getter reads.
    const { description } = schema as { description?: string }
    return description ? { ...result, description } : result
  }

  /** A TypeBox schema is JSON Schema already: a copy without TypeBox's own `~` keys, as the input it accepts. */
  static #typebox(value: unknown): unknown {
    if (Array.isArray(value)) return value.map((item) => SchemaConverter.#typebox(item))
    if (typeof value !== 'object' || value === null) return value
    const result = Object.fromEntries(Object.entries(value).filter(([key]) => !key.startsWith('~')).map(([key, item]) => [key, SchemaConverter.#typebox(item)]))
    // A property with a default may be left out by the client: TypeBox fills it in.
    const { properties, required } = result
    if (Array.isArray(required) && typeof properties === 'object' && properties !== null) {
      const filled = required.filter((key) => {
        const property: unknown = typeof key === 'string' ? Reflect.get(properties, key) : undefined
        return !(typeof property === 'object' && property !== null && 'default' in property)
      })
      if (filled.length > 0) result.required = filled
      else delete result.required
    }
    return result
  }

  /**
   * Runs user code (hook, `defaultValue()`, `z.lazy` getter) without
   * letting an exception bring the build down: returns `undefined` and records the warning.
   */
  #guard<T>(callback: () => T, warning: string): { value: T } | undefined {
    try {
      return { value: callback() }
    } catch (error) {
      this.#warnings.add(`${warning}: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }

  /**
   * Converts a `default` value into JSON: `bigint` becomes a number (if safe) or
   * string, `Date` becomes ISO 8601, `Map`/`Set` become arrays; plain objects and
   * arrays are converted recursively. `undefined` when there is no
   * representation (function, symbol, `undefined`, NaN/Infinity, class
   * instance, cycle): the `default` must be omitted.
   */
  static jsonDefault(value: unknown, seen: Set<object> = new Set()): { value: unknown } | undefined {
    switch (typeof value) {
    case 'string':
    case 'boolean': return { value }
    case 'number': return Number.isFinite(value) ? { value } : undefined
    case 'bigint': return { value: Number.isSafeInteger(Number(value)) ? Number(value) : String(value) }
    case 'object': return SchemaConverter.#jsonObject(value, seen)
    default: return undefined
    }
  }

  static #jsonObject(value: object | null, seen: Set<object>): { value: unknown } | undefined {
    if (value === null) return { value: null }
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : { value: value.toISOString() }
    if (seen.has(value)) return undefined
    const prototype: unknown = Object.getPrototypeOf(value)
    const list = value instanceof Map || value instanceof Set || Array.isArray(value)
    if (!list && prototype !== Object.prototype && prototype !== null) return undefined

    seen.add(value)
    const entries: [string, unknown][] = list ? [...(value as Iterable<unknown>)].map((item, index) => [String(index), item]) : Object.entries(value)
    const result: Record<string, unknown> = {}
    for (const [key, item] of entries) {
      const converted = SchemaConverter.jsonDefault(item, seen)
      if (!converted) return undefined
      result[key] = converted.value
    }
    seen.delete(value)
    return { value: list ? Object.values(result) : result }
  }

  /** `schema` with the `default` as JSON, or without it (with a warning) when there is no representation. */
  #withDefault(schema: JsonSchema, read: () => unknown): JsonSchema {
    const raw = this.#guard(read, 'A default value threw; `default` was omitted')
    if (!raw) return schema
    const value = SchemaConverter.jsonDefault(raw.value)
    if (value) return { ...schema, default: value.value }
    this.#warnings.add('A default value has no JSON representation (function, symbol, class instance, NaN or cycle); `default` was omitted')
    return schema
  }

  #unsupported(message: string): JsonSchema {
    this.#warnings.add(message)
    return {}
  }

  #zod(schema: AnySchema): JsonSchema {
    const def = SchemaConverter.#definition(schema)
    switch (def.typeName) {
    case 'ZodString': return this.#zodString(def.checks)
    case 'ZodNumber': return SchemaConverter.#zodNumber(def.checks)
    case 'ZodBigInt': return { type: 'integer', format: 'int64' }
    case 'ZodBoolean': return { type: 'boolean' }
    case 'ZodDate': return { type: 'string', format: 'date-time' }
    case 'ZodNull': return { type: 'null' }
    case 'ZodUndefined':
    case 'ZodNever': return { not: {} }
    case 'ZodAny':
    case 'ZodUnknown':
    case 'ZodVoid': return {}
    case 'ZodLiteral': return this.#literal(def.values ? [...def.values] : [def.value])
    case 'ZodEnum': return this.#enum(def.values)
    case 'ZodNativeEnum': return this.#enum(SchemaConverter.#nativeEnumValues(def.values))
    case 'ZodFile': return { type: 'string', contentMediaType: 'application/octet-stream' }
    // zod 4 objects can refer to themselves through getters, without `z.lazy`.
    case 'ZodObject': return this.#recursiveSchema(schema, () => this.#zodObject(def))
    case 'ZodArray': return this.#zodArray(def)
    case 'ZodTuple': return this.#zodTuple(def, !('_zod' in (schema as object)))
    case 'ZodUnion': return { anyOf: [...def.options].map((option) => this.convert(option)) }
    case 'ZodDiscriminatedUnion': return { oneOf: [...def.options].map((option) => this.convert(option)) }
    case 'ZodIntersection': return { allOf: [this.convert(def.left), this.convert(def.right)] }
    case 'ZodRecord': return this.#zodRecord(def)
    case 'ZodMap': return {
      type: 'array',
      items: { type: 'array', prefixItems: [this.convert(def.keyType), this.convert(def.valueType)], minItems: 2, maxItems: 2 }
    }
    case 'ZodSet': return this.#zodSet(def)
    case 'ZodOptional':
    case 'ZodCatch':
    case 'ZodReadonly': return this.convert(def.innerType)
    case 'ZodBranded':
    case 'ZodPromise': return this.convert(def.type)
    case 'ZodNullable': return SchemaConverter.nullable(this.convert(def.innerType))
    case 'ZodDefault': return this.#withDefault(this.convert(def.innerType), () => def.defaultValue())
    case 'ZodEffects': return this.convert(def.schema)
    case 'ZodPipeline': return this.convert(def.in)
    case 'ZodTransform': return {}
    case 'ZodLazy': return this.#recursiveSchema(schema, () => {
      const inner = this.#guard(() => def.getter(), 'A z.lazy getter threw; the schema is documented as `{}`')
      return inner ? this.convert(inner.value) : {}
    })
    default: return this.#unsupported(`Unsupported zod type: ${def.typeName}`)
    }
  }

  #zodString(checks: ZodCheck[]): JsonSchema {
    const result: JsonSchema = { type: 'string' }
    const patterns: string[] = []
    for (const check of checks) {
      const format = STRING_FORMATS[check.kind]
      if (format) result.format = format
      else if (check.kind === 'min') result.minLength = check.value as number
      else if (check.kind === 'max') result.maxLength = check.value as number
      else if (check.kind === 'length') Object.assign(result, { minLength: check.value, maxLength: check.value })
      else if (check.kind === 'ip') Object.assign(result, check.version ? { format: `ip${check.version}` } : { anyOf: [{ format: 'ipv4' }, { format: 'ipv6' }] })
      else if (check.kind === 'base64') result.contentEncoding = 'base64'
      else if (check.kind === 'regex') patterns.push(this.#regexSource(check.regex as RegExp))
      else if (check.kind === 'startsWith') patterns.push(`^${SchemaConverter.escapeRegex(String(check.value))}`)
      else if (check.kind === 'endsWith') patterns.push(`${SchemaConverter.escapeRegex(String(check.value))}$`)
      else if (check.kind === 'includes') patterns.push(SchemaConverter.escapeRegex(String(check.value)))
    }
    return SchemaConverter.#withPatterns(result, patterns)
  }

  /** `pattern` carries no flags: `i`, `m`, `s` and `y` change the meaning and produce a warning. */
  #regexSource(regex: RegExp): string {
    const flags = regex.flags.replace(/[gud]/g, '')
    if (flags) this.#warnings.add(`Regex flags "${flags}" are not representable in a JSON Schema pattern; /${regex.source}/ is documented without them`)
    return regex.source
  }

  static #withPatterns(result: JsonSchema, patterns: string[]): JsonSchema {
    if (patterns.length === 1) result.pattern = patterns[0]
    if (patterns.length > 1) result.allOf = patterns.map((pattern) => ({ pattern }))
    return result
  }

  static #zodNumber(checks: ZodCheck[]): JsonSchema {
    const result: JsonSchema = { type: 'number' }
    for (const check of checks) {
      const value = check.value as number
      if (check.kind === 'int') result.type = 'integer'
      else if (check.kind === 'min') result[check.inclusive ? 'minimum' : 'exclusiveMinimum'] = value
      else if (check.kind === 'max') result[check.inclusive ? 'maximum' : 'exclusiveMaximum'] = value
      else if (check.kind === 'multipleOf') result.multipleOf = value
    }
    return result
  }

  /** zod 4 literals take several values. */
  #literal(values: readonly unknown[]): JsonSchema {
    if (values.length > 1) {
      return values.every((value) => typeof value === 'string' || typeof value === 'number')
        ? SchemaConverter.enumSchema(values)
        : { anyOf: values.map((value) => this.#literal([value])) }
    }
    const [value] = values
    if (value === null) return { type: 'null' }
    if (value === undefined) return { not: {} }
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return { type: typeof value, const: value }
    return this.#unsupported(`Unsupported literal type: ${typeof value}`)
  }

  /**
   * Enum of strings and/or numbers: a single `type` or `['string', 'number']`.
   * An empty enum accepts nothing: `{ not: {} }` (`enum: []` is invalid).
   */
  static enumSchema(values: readonly unknown[]): JsonSchema {
    if (values.length === 0) return { not: {} }
    const types = [...new Set(values.map((value) => typeof value))]
    return { type: types.length === 1 ? types[0] : types, enum: [...values] }
  }

  #enum(values: readonly unknown[]): JsonSchema {
    if (values.length === 0) this.#warnings.add('Empty enum documented as `{ not: {} }` (accepts no value)')
    return SchemaConverter.enumSchema(values)
  }

  /** Removes the reverse keys TypeScript generates for numeric enums. */
  static #nativeEnumValues(values: Record<string, string | number>): (string | number)[] {
    return Object.keys(values)
      .filter((key) => typeof values[values[key] as string] !== 'number')
      .map((key) => values[key] as string | number)
  }

  #zodObject(def: ZodDef): JsonSchema {
    const result: JsonSchema = { type: 'object', properties: {} }
    const required: string[] = []
    for (const [key, value] of Object.entries(def.shape())) {
      (result.properties as Record<string, JsonSchema>)[key] = this.convert(value)
      if (this.isRequired(value)) required.push(key)
    }
    if (required.length > 0) result.required = required
    if (def.catchall && SchemaConverter.#definition(def.catchall).typeName !== 'ZodNever') result.additionalProperties = this.convert(def.catchall)
    else if (def.unknownKeys === 'strict') result.additionalProperties = false
    return result
  }

  #zodArray(def: ZodDef): JsonSchema {
    const result: JsonSchema = { type: 'array', items: this.convert(def.type) }
    if (def.minLength) result.minItems = def.minLength.value
    if (def.maxLength) result.maxItems = def.maxLength.value
    if (def.exactLength) Object.assign(result, { minItems: def.exactLength.value, maxItems: def.exactLength.value })
    return result
  }

  /** @param everyItem - zod 3 refuses a tuple without its optional items at the end; zod 4 accepts it. */
  #zodTuple(def: ZodDef, everyItem: boolean): JsonSchema {
    const prefixItems = def.items.map((item) => this.convert(item))
    const minItems = everyItem ? prefixItems.length : def.items.findLastIndex((item) => this.isRequired(item)) + 1
    if (def.rest) return { type: 'array', prefixItems, items: this.convert(def.rest), minItems }
    return { type: 'array', prefixItems, items: false, minItems, maxItems: prefixItems.length }
  }

  #zodRecord(def: ZodDef): JsonSchema {
    const result: JsonSchema = { type: 'object', additionalProperties: this.convert(def.valueType) }
    const key = SchemaConverter.#definition(def.keyType)
    // `z.record(z.string(), X)` without checks does not restrict the keys.
    if (key.typeName !== 'ZodString' || key.checks.length > 0) result.propertyNames = this.convert(def.keyType)
    return result
  }

  #zodSet(def: ZodDef): JsonSchema {
    const result: JsonSchema = { type: 'array', uniqueItems: true, items: this.convert(def.valueType) }
    if (def.minSize) result.minItems = def.minSize.value
    if (def.maxSize) result.maxItems = def.maxSize.value
    if (def.exactSize) Object.assign(result, { minItems: def.exactSize.value, maxItems: def.exactSize.value })
    return result
  }

  /**
   * A schema that contains itself becomes a component (`#/components/schemas/LazyN`) and the
   * reentries become `$ref`, without blowing the stack. Any other schema is inline.
   */
  #recursiveSchema(schema: object, convert: () => JsonSchema): JsonSchema {
    const known = this.#recursion.get(schema)
    if (known) {
      known.name ??= `Lazy${this.#recursive += 1}`
      return { $ref: `#/components/schemas/${known.name}` }
    }
    const state: RecursionState = {}
    this.#recursion.set(schema, state)
    const result = convert()
    if (state.name === undefined) {
      this.#recursion.delete(schema)
      return result
    }
    this.components[state.name] = result
    return { $ref: `#/components/schemas/${state.name}` }
  }

  /** `type: [t, 'null']` for simple types, `anyOf` for the rest. */
  static nullable(schema: JsonSchema): JsonSchema {
    if (typeof schema.type === 'string' && schema.enum === undefined && schema.const === undefined) {
      return { ...schema, type: [schema.type, 'null'] }
    }
    return { anyOf: [schema, { type: 'null' }] }
  }

  /**
   * Escapes literal text for use in `pattern`. Only the ECMA-262
   * SyntaxCharacters: `\-` and `\/` outside a class are invalid in Unicode mode (`u`),
   * used by validators such as Ajv.
   */
  static escapeRegex(value: string): string {
    return value.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
  }
}
