import { vendor, validate, type AnySchema } from '@asterflow/router'
import type { JsonSchema, SchemaConvertHook } from '../types/openapi'
import { toJSONSchema } from 'zod/v4'
import { zodToJsonSchema } from 'zod-to-json-schema'
import type { SchemaConverterOptions } from '../types/schemaConverter'

/**
 * Converts validation schemas into JSON Schema, the OpenAPI 3.1 dialect, through the
 * maintained converters: `z.toJSONSchema` for zod 4 and `zod-to-json-schema` for zod 3. A TypeBox
 * schema already is JSON Schema and passes through. The input side is documented.
 */
export class SchemaConverter {
  readonly components: Record<string, JsonSchema>
  readonly #custom?: SchemaConvertHook
  readonly #warnings = new Set<string>()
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

  /**
   * `true`/`false` by the schema shape, without parsing: zod 4 exposes it as `_zod.optin`;
   * zod 3 only through its wrappers. `undefined` when it cannot be known.
   */
  static #structurallyOptional(schema: unknown): boolean | undefined {
    const zod4 = (schema as { _zod?: { optin?: string } })._zod
    if (zod4) return zod4.optin === 'optional'
    const def = (schema as { _def?: { typeName?: string, schema?: unknown, in?: unknown } })._def
    switch (def?.typeName) {
    case 'ZodOptional':
    case 'ZodDefault':
    case 'ZodCatch': return true
    case 'ZodEffects': return SchemaConverter.#structurallyOptional(def.schema)
    case 'ZodPipeline': return SchemaConverter.#structurallyOptional(def.in)
    default: return undefined
    }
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

  #unsupported(message: string): JsonSchema {
    this.#warnings.add(message)
    return {}
  }

  /** zod 4: Standard JSON Schema (`~standard.jsonSchema`) or `z.toJSONSchema`, input side; zod 3: `zod-to-json-schema`. Recursive parts go to `components`. */
  #zod(schema: AnySchema): JsonSchema {
    const standard = (schema as { '~standard'?: { jsonSchema?: { input?: (options: { target: string }) => unknown } } })['~standard']?.jsonSchema
    const result = this.#guard(() => (standard?.input
      // Standard JSON Schema: the schema's own zod converts it, whatever its version.
      ? standard.input({ target: 'draft-2020-12' })
      : '_zod' in schema
        ? toJSONSchema(schema as never, { io: 'input', target: 'draft-2020-12', unrepresentable: 'any', cycles: 'ref', reused: 'inline' })
        : zodToJsonSchema(schema as never, { target: 'jsonSchema2019-09', $refStrategy: 'root', definitionPath: '$defs', effectStrategy: 'input', pipeStrategy: 'input', removeAdditionalStrategy: 'strict', allowedAdditionalProperties: undefined })) as JsonSchema,
    'The zod schema could not be converted; it is documented as `{}`')
    if (!result) return {}
    const { $schema, $defs, definitions, ...rest } = result.value as JsonSchema & { $defs?: Record<string, JsonSchema>, definitions?: Record<string, JsonSchema> }
    void $schema
    const defs = { ...definitions, ...$defs }
    const names = new Map<string, string>()
    for (const name of Object.keys(defs)) names.set(name, `Lazy${this.#recursive += 1}`)
    let root: string | undefined
    // zod-to-json-schema points recursion at a path of the root (`#/properties/a`): that part becomes a component.
    const pointers = new Map<string, string>()
    const ref = (target: string): string => {
      if (target === '#') return `#/components/schemas/${root ??= `Lazy${this.#recursive += 1}`}`
      const name = /^#\/(?:\$defs|definitions)\/(.+)$/.exec(target)?.[1]
      if (name && names.has(name)) return `#/components/schemas/${names.get(name)}`
      if (!target.startsWith('#/')) return target
      let component = pointers.get(target)
      if (component === undefined) pointers.set(target, component = `Lazy${this.#recursive += 1}`)
      return `#/components/schemas/${component}`
    }
    const rewrite = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(rewrite)
      if (typeof value !== 'object' || value === null) return value
      const entries: [string, unknown][] = []
      for (const [key, item] of Object.entries(value)) {
        if (key === '$ref' && typeof item === 'string') entries.push([key, ref(item)])
        else if (key === 'default') this.#default(entries, item)
        else entries.push([key, rewrite(item)])
      }
      return Object.fromEntries(entries)
    }
    for (const [name, def] of Object.entries(defs)) this.components[names.get(name)!] = rewrite(def) as JsonSchema
    const converted = SchemaConverter.#defined(rewrite(rest) as JsonSchema)
    for (const [pointer, name] of pointers) {
      const target = pointer.slice(2).split('/').reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key.replaceAll('~1', '/').replaceAll('~0', '~')], rest)
      this.components[name] = target === undefined ? {} : rewrite(target) as JsonSchema
    }
    if (root === undefined) return converted
    // The schema refers to itself (`#`): it becomes a component, like the `$defs`.
    this.components[root] = converted
    return { $ref: `#/components/schemas/${root}` }
  }

  /** `x.optional()` of zod 3 converts to `anyOf: [{ not: {} }, x]`; whether a value is required is documented apart. */
  static #defined(schema: JsonSchema): JsonSchema {
    const { anyOf, ...rest } = schema as JsonSchema & { anyOf?: JsonSchema[] }
    const members = anyOf?.filter((member) => !(Object.keys(member).length === 1 && JSON.stringify(member.not) === '{}'))
    if (!anyOf || !members || members.length === anyOf.length) return schema
    return members.length === 1 ? { ...rest, ...members[0] } : { ...rest, anyOf: members }
  }

  /** A `default` as JSON (bigint, Date...), or left out with a warning when it has no JSON form. */
  #default(entries: [string, unknown][], value: unknown): void {
    const converted = SchemaConverter.jsonDefault(value)
    if (converted) entries.push(['default', converted.value])
    else this.#warnings.add('A default value has no JSON representation (function, symbol, class instance, NaN or cycle); `default` was omitted')
  }
}
