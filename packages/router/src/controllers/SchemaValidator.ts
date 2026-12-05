import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { AnySchema, SchemaIssue, SchemaResult } from '../types/schema'

/**
 * Validates a value with any Standard Schema. The core, the plugins and the adapters all
 * validate through this class, so every 422 response has the same issue shape.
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
   * does), so an unsupported value fails there and not on the first request.
   *
   * @returns The `vendor` of the schema: `'zod'`, `'kfg'`, `'valibot'`...
   * @throws {TypeError} When `schema` is not a Standard Schema.
   */
  static kind(schema: unknown): string {
    const standard: unknown = typeof schema === 'object' && schema !== null || typeof schema === 'function' ? Reflect.get(schema, '~standard') : undefined
    if (typeof standard === 'object' && standard !== null && 'validate' in standard && typeof standard.validate === 'function') {
      return 'vendor' in standard ? String(standard.vendor) : 'unknown'
    }
    throw new TypeError(
      'Unsupported schema: expected a Standard Schema (zod 3.24+, zod 4, valibot, arktype...). ' +
      'Wrap kfg schemas with `kfg(c.object({ ... }))` from "@asterflow/kfg".'
    )
  }

  /**
   * Validates `value`. Synchronous: a schema that answers with a promise (an async refinement
   * or transform) throws.
   *
   * @param value - Value to validate (never mutated).
   * @returns `{ success: true, data }` with defaults and transforms applied, or `{ success: false, issues }`.
   * @throws {TypeError} When the schema is not supported or is async.
   */
  static validate<const S extends AnySchema>(schema: S, value: unknown): SchemaResult
  static validate(schema: AnySchema, value: unknown): SchemaResult {
    SchemaValidator.kind(schema)
    const result = schema['~standard'].validate(value)
    if (result instanceof Promise) {
      result.catch(() => {})
      throw new TypeError('Async schemas are not supported: remove the async refinement or transform')
    }
    return result.issues
      ? { success: false, issues: result.issues.map(SchemaValidator.#issue) }
      : { success: true, data: result.value }
  }

  /** Same shape for every library; `code` and `received` are zod's, when it is zod. */
  static #issue(issue: StandardSchemaV1.Issue & { code?: unknown, received?: unknown }): SchemaIssue {
    const { code, message, path = [], received } = issue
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
}
