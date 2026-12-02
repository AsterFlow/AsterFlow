import type { AnySchema, SchemaIssue, SchemaKind, SchemaResult, Zod3Schema, Zod4Schema } from '../types/schema'
import { KfgValidator } from './KfgValidator'

/** Marker of a TypeBox schema, the form `c` (kfg) produces. */
const TYPEBOX_KIND = Symbol.for('TypeBox.Kind')

/** Issue fields read from zod 3 and zod 4. */
interface ZodIssue {
  code?: string
  message: string
  path: readonly PropertyKey[]
  /** Present in the zod 3 `invalid_enum_value` issue, whose default message repeats it. */
  received?: unknown
}

/** What the zod `safeParse` returns. */
type ZodResult = { success: true, data: unknown } | { success: false, error: { issues: readonly ZodIssue[] } }

/**
 * Validates a value with any supported schema: zod 3, zod 4 or the `c` builder of `kfg`.
 * The core, the plugins and the adapters all validate through this class, so every
 * 422 response has the same issue shape.
 *
 * @example
 * ```ts
 * const result = SchemaValidator.validate(z.object({ id: z.string() }), body)
 * if (result.success) use(result.data)
 * else report(result.issues) // [{ path: ['id'], message: 'Required', code: 'invalid_type' }]
 * ```
 */
export class SchemaValidator {
  /**
   * Library `schema` was built with. Call it where a schema is declared (as `.schema()`
   * does): an unsupported value fails there, and `kfg` is loaded when it is needed.
   *
   * @param schema - Any value.
   * @returns `'zod3'`, `'zod4'` or `'kfg'`.
   * @throws {TypeError} When `schema` is none of them.
   */
  static kind(schema: unknown): SchemaKind {
    if (typeof schema === 'object' && schema !== null) {
      if ('safeParse' in schema && typeof schema.safeParse === 'function') {
        if ('_zod' in schema) return 'zod4'
        if ('_def' in schema && typeof schema._def === 'object' && schema._def !== null && 'typeName' in schema._def) return 'zod3'
      }
      if (TYPEBOX_KIND in schema) {
        KfgValidator.preload()
        return 'kfg'
      }
    }
    throw new TypeError(
      'Unsupported schema: expected a zod 3 or zod 4 schema (`z.object({ ... })`) or a kfg schema (`c.object({ ... })` from "kfg"). ' +
      'Schemas of @caeljs/tsh are not accepted since 3.0: rebuild them with `c` from "kfg".'
    )
  }

  /**
   * Validates `value`. Synchronous: an async refinement or transform throws.
   *
   * @param schema - zod 3, zod 4 or kfg schema.
   * @param value - Value to validate (never mutated).
   * @returns `{ success: true, data }` with defaults and transforms applied, or `{ success: false, issues }`.
   * @throws {TypeError} When the schema is not supported.
   */
  static validate<const S extends AnySchema>(schema: S, value: unknown): SchemaResult
  static validate(schema: AnySchema, value: unknown): SchemaResult {
    if (SchemaValidator.kind(schema) === 'kfg') return KfgValidator.validate(schema, value)
    const result = (schema as Zod3Schema | Zod4Schema).safeParse(value) as ZodResult
    return result.success
      ? { success: true, data: result.data }
      : { success: false, issues: result.error.issues.map(SchemaValidator.#zodIssue) }
  }

  /** Converts a zod issue, without the received value that some zod 3 messages repeat. */
  static #zodIssue({ code, message, path, received }: ZodIssue): SchemaIssue {
    return {
      path: path.map((key) => typeof key === 'symbol' ? String(key) : key),
      message: code === 'invalid_enum_value' ? message.replace(`, received '${String(received)}'`, () => '') : message,
      code: code ?? 'custom'
    }
  }
}
