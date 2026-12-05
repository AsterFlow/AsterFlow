/**
 * TypeBox (`typebox` 1.x) route schemas. Import it once, before declaring routes:
 *
 * ```ts
 * import '@asterflow/router/typebox'
 * import { Type } from 'typebox'
 *
 * new Method({ path: '/users/:id', type: 'get', params: Type.Object({ id: Type.Number() }) })
 * ```
 *
 * Values are cloned, then defaults, conversion (`'1'` to `1` in query and params) and cleaning
 * (unknown keys dropped, like zod) run before the check, as TypeBox's own `Value.Parse` does.
 */
import { register, type SchemaIssue, type SchemaResult } from '@asterflow/router'
import type { StaticDecode, TSchema } from 'typebox'
import { Compile, type Validator } from 'typebox/compile'
import type { TLocalizedValidationError } from 'typebox/error'
import { Clone } from 'typebox/value'

/** A TypeBox schema: every TypeBox type has a `~kind`. */
type TypeBoxSchema = TSchema & { readonly '~kind': string }

declare module '@asterflow/router' {
  interface Schemas<S> {
    typebox: { schema: TypeBoxSchema, output: S extends TypeBoxSchema ? StaticDecode<S> : never }
  }
}

const validators = new WeakMap<object, Validator>()

register({
  vendor: 'typebox',
  test: (schema) => '~kind' in schema && !('~standard' in schema),
  validate(schema, value): SchemaResult {
    let validator = validators.get(schema)
    if (!validator) {
      validator = Compile(schema)
      validators.set(schema, validator)
    }
    const parsed = validator.Clean(validator.Convert(validator.Default(Clone(value))))
    if (!validator.Check(parsed)) return { success: false, issues: validator.Errors(parsed).flatMap(issues) }
    try {
      return { success: true, data: validator.Decode(parsed) }
    } catch (error) {
      return { success: false, issues: [{ path: [], message: error instanceof Error ? error.message : 'Decode failed', code: 'custom' }] }
    }
  }
})

/** A missing key becomes one issue per key, on the key itself (TypeBox reports them on the parent object). */
function issues(error: TLocalizedValidationError): SchemaIssue[] {
  const path = error.instancePath.split('/').slice(1).map((segment) => {
    const key = segment.replaceAll('~1', '/').replaceAll('~0', '~')
    return /^(0|[1-9]\d*)$/.test(key) ? Number(key) : key
  })
  if (error.keyword !== 'required') return [{ path, message: error.message, code: error.keyword }]
  return error.params.requiredProperties.map((key) => ({ path: [...path, key], message: 'Required', code: 'required' }))
}
