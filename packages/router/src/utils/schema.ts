import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { AnySchema, SchemaIssue, SchemaResult } from '../types/schema'

/**
 * Library `schema` was built with. Call it where a schema is declared (as `.schema()`
 * does), so an unsupported value fails there and not on the first request.
 *
 * @returns The `vendor` of the schema: `'zod'`, `'valibot'`, `'arktype'`...
 * @throws {TypeError} When `schema` is not a Standard Schema.
 */
export function vendor(schema: unknown): string {
  const standard: unknown = typeof schema === 'object' && schema !== null || typeof schema === 'function' ? Reflect.get(schema, '~standard') : undefined
  if (typeof standard === 'object' && standard !== null && 'validate' in standard && typeof standard.validate === 'function') {
    return 'vendor' in standard ? String(standard.vendor) : 'unknown'
  }
  throw new TypeError('Unsupported schema: expected a Standard Schema (zod 3.24+, zod 4, valibot, arktype...)')
}

/**
 * Validates `value` with any Standard Schema. The core, the plugins and the adapters all
 * validate through it, so every 422 response has the same issue shape. Synchronous: a schema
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
  vendor(schema)
  const result = schema['~standard'].validate(value)
  if (result instanceof Promise) {
    result.catch(() => {})
    throw new TypeError('Async schemas are not supported: remove the async refinement or transform')
  }
  return result.issues
    ? { success: false, issues: result.issues.map(issue) }
    : { success: true, data: result.value }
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
