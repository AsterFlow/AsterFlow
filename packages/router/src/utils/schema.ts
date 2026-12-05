import { createRequire } from 'node:module'
import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { TSchema } from 'typebox'
import type { TLocalizedValidationError } from 'typebox/error'
import type { AnySchema, Resolved, SchemaIssue, SchemaResult } from '../types/schema'

/**
 * The parts of the optional `typebox` peer that `validate` uses. Kept here, out of the published
 * declarations, so that a project without typebox gets no `typeof import('typebox')` in them.
 */
type TypeBox = Pick<typeof import('typebox'), 'IsArray' | 'IsCodec' | 'IsObject' | 'IsTuple'>
  & Pick<typeof import('typebox/compile'), 'Compile'>
  & Pick<typeof import('typebox/value'), 'Clone' | 'DecodeUnsafe' | 'HasCodec'>

const resolved = new WeakMap<object, Resolved>()
const codecs = new WeakMap<TSchema, boolean>()

/**
 * Library `schema` was built with. Call it where a schema is declared (as `.schema()`
 * does), so an unsupported value fails there and not on the first request.
 *
 * @returns The `vendor` of the schema: `'zod'`, `'valibot'`, `'arktype'`, `'typebox'`...
 * @throws {TypeError} When `schema` is neither a Standard Schema nor a TypeBox 1.x schema, or is TypeBox and `typebox` is not installed.
 */
export function vendor(schema: unknown): string {
  return resolve(schema).vendor
}

/**
 * Validates `value` with any Standard Schema or a TypeBox 1.x schema.
 * The core, the plugins and the adapters all validate through it, so every 422 response has the same issue shape. Synchronous: a schema
 * that answers with a promise (an async refinement or transform) throws.
 *
 * @param value - Value to validate (never mutated).
 * @returns `{ success: true, data }` with defaults and transforms applied, or `{ success: false, issues }`.
 * @throws {TypeError} When the schema is not supported or is async.
 * @example
 * ```ts
 * const result = validate(z.object({ id: z.string() }), body)
 * if (result.success) use(result.data)
 * else report(result.issues) // [{ path: ['id'], message: 'Required', code: 'invalid_type' }]
 * ```
 */
export function validate<const S extends AnySchema>(schema: S, value: unknown): SchemaResult
export function validate(schema: AnySchema, value: unknown): SchemaResult {
  return resolve(schema).run(value)
}

/** Finds the library of `schema` once; later calls are one WeakMap lookup. */
function resolve(schema: unknown): Resolved {
  if (typeof schema !== 'object' && typeof schema !== 'function' || schema === null) throw unsupported(schema)
  let entry = resolved.get(schema)
  if (entry) return entry
  const standard: unknown = Reflect.get(schema, '~standard')
  if (typeof standard === 'object' && standard !== null && 'validate' in standard && typeof standard.validate === 'function') {
    entry = { vendor: 'vendor' in standard ? String(standard.vendor) : 'unknown', run: standardRun(standard as StandardSchemaV1.Props) }
  } else if ('~kind' in schema) {
    entry = { vendor: 'typebox', run: typeboxRun(schema as TSchema) }
  } else throw unsupported(schema)
  resolved.set(schema, entry)
  return entry
}

function unsupported(schema: unknown): TypeError {
  if (typeof schema === 'object' && schema !== null && Symbol.for('TypeBox.Kind') in schema) {
    return new TypeError('Unsupported schema: @sinclair/typebox is not supported, use typebox 1.x')
  }
  return new TypeError('Unsupported schema: expected a Standard Schema (zod 3.24+, zod 4, valibot, arktype...) or a TypeBox schema')
}

function standardRun(standard: StandardSchemaV1.Props): Resolved['run'] {
  return (value) => {
    const result = standard.validate(value)
    if (result instanceof Promise) {
      result.catch(() => {})
      throw new TypeError('Async schemas are not supported: remove the async refinement or transform')
    }
    return result.issues
      ? { success: false, issues: result.issues.map(issue) }
      : { success: true, data: result.value }
  }
}

/** Same shape for every library; `code` and `received` are zod's, when it is zod. */
function issue(item: StandardSchemaV1.Issue & { code?: unknown, received?: unknown }): SchemaIssue {
  const { code, message, path = [], received } = item
  return {
    path: path.map((segment) => {
      const key = typeof segment === 'object' ? segment.key : segment
      return typeof key === 'symbol' ? String(key) : key
    }),
    // zod 3 repeats the received value in this message.
    message: code === 'invalid_enum_value' ? message.replace(`, received '${String(received)}'`, () => '') : message,
    code: typeof code === 'string' ? code : 'custom'
  }
}

/**
 * `typebox` is an optional peer, loaded on the first TypeBox schema; synchronously, as `require()` of an
 * ES module (Node 20.19+). Called once per schema; `require` caches the modules.
 */
function load(): TypeBox {
  const read = createRequire(typeof __filename === 'string' ? __filename : import.meta.url)
  try {
    const { IsArray, IsCodec, IsObject, IsTuple }: typeof import('typebox') = read('typebox')
    const { Compile }: typeof import('typebox/compile') = read('typebox/compile')
    const { Clone, DecodeUnsafe, HasCodec }: typeof import('typebox/value') = read('typebox/value')
    return { IsArray, IsCodec, IsObject, IsTuple, Compile, Clone, DecodeUnsafe, HasCodec }
  } catch (error) {
    throw new TypeError('TypeBox schema found but "typebox" is not installed: bun add typebox', { cause: error })
  }
}

/**
 * The steps of TypeBox's `Value.Parse`: defaults, conversion (`'1'` to `1` in query and params),
 * cleaning (unknown keys dropped, like zod), check, then decode.
 */
function typeboxRun(schema: TSchema): Resolved['run'] {
  const typebox = load()
  const validator = typebox.Compile(schema)
  const codec = typebox.HasCodec(schema)
  return (value) => {
    // Default, Convert and Clean change objects in place, and `validate` never mutates its input.
    const parsed = validator.Clean(validator.Convert(validator.Default(typeof value === 'object' && value !== null ? typebox.Clone(value) : value)))
    if (!validator.Check(parsed)) return { success: false, issues: validator.Errors(parsed).flatMap(issues) }
    if (!codec) return { success: true, data: parsed }
    const failures: SchemaIssue[] = []
    const data = decode(typebox, schema, parsed, [], failures)
    return failures.length ? { success: false, issues: failures } : { success: true, data }
  }
}

/** Runs the codecs under `schema` one subtree at a time, so a codec that throws reports its own path. */
function decode(typebox: TypeBox, schema: TSchema, value: unknown, path: (string | number)[], failures: SchemaIssue[]): unknown {
  const { DecodeUnsafe, HasCodec, IsArray, IsCodec, IsObject, IsTuple } = typebox
  let codec = codecs.get(schema)
  if (codec === undefined) codecs.set(schema, codec = HasCodec(schema))
  if (!codec) return value
  if (!IsCodec(schema)) {
    if (IsObject(schema) && typeof value === 'object' && value !== null && !Array.isArray(value)) {
      const target = value as Record<string, unknown>
      for (const [key, property] of Object.entries(schema.properties)) {
        if (Object.hasOwn(target, key) && target[key] !== undefined) target[key] = decode(typebox, property, target[key], [...path, key], failures)
      }
      return target
    }
    if (IsArray(schema) && Array.isArray(value)) return value.map((item: unknown, index) => decode(typebox, schema.items, item, [...path, index], failures))
    if (IsTuple(schema) && Array.isArray(value)) {
      // Check passed, so the value has exactly one element per item.
      const items: TSchema[] = schema.items
      return items.map((item, index): unknown => decode(typebox, item, value[index], [...path, index], failures))
    }
  }
  try {
    return DecodeUnsafe({}, schema, value)
  } catch (error) {
    failures.push({ path, message: error instanceof Error ? error.message : 'Decode failed', code: 'custom' })
    return value
  }
}

/** A missing key becomes one issue per key, on the key itself (TypeBox reports them on the parent object). */
function issues(error: TLocalizedValidationError): SchemaIssue[] {
  const path = error.instancePath.split('/').slice(1).map((segment) => {
    const key = segment.replaceAll('~1', '/').replaceAll('~0', '~')
    return /^(0|[1-9]\d*)$/.test(key) ? Number(key) : key
  })
  if (error.keyword !== 'required') return [{ path, message: error.message, code: error.keyword }]
  return error.params.requiredProperties.map((key) => ({ path: [...path, key], message: 'Required', code: 'required' }))
}
