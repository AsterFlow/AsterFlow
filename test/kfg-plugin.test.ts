import { describe, expect, test } from 'bun:test'
import { kfg, type KfgSchema } from '@asterflow/kfg'
import { Method, SchemaValidator, type SchemaIssue } from '@asterflow/router'
import { c } from 'kfg'

const validate = (schema: KfgSchema, value: unknown) => SchemaValidator.validate(kfg(schema), value)

function issuesOf(schema: KfgSchema, value: unknown): SchemaIssue[] {
  const result = validate(schema, value)
  if (result.success) throw new Error('expected a failure')
  return result.issues
}

test('kfg() returns the same schema, marked once as a Standard Schema of vendor kfg', () => {
  const schema = c.string()
  expect(kfg(schema) as object).toBe(schema)
  expect(kfg(schema)['~standard']).toBe(schema['~standard' as never])
  expect(SchemaValidator.kind(schema)).toBe('kfg')
  expect(Object.keys(schema)).not.toContain('~standard')
})

test('a c schema without kfg() is refused where the route is declared', () => {
  expect(() => new Method().schema(c.object({}) as never)).toThrow('kfg(c.object({ ... }))')
})

describe('kfg', () => {
  const user = c.object({
    name: c.string({ minLength: 2 }),
    role: c.enum(['user', 'admin'], { default: 'user' }),
    email: c.optional(c.email()),
    tags: c.array(c.string(), { default: [] }),
    address: c.object({ zip: c.string(), port: c.optional(c.port()) })
  })

  test('applies defaults and conversions without touching the input or the schema', () => {
    const input = { name: 'ana', address: { zip: 12345, port: '80' } }
    const schemaBefore = JSON.stringify(user)
    expect(validate(user, input)).toEqual({
      success: true,
      data: { name: 'ana', role: 'user', tags: [], address: { zip: '12345', port: 80 } }
    })
    expect(input).toEqual({ name: 'ana', address: { zip: 12345, port: '80' } })
    expect(JSON.stringify(user)).toBe(schemaBefore)
  })

  test('reports one issue per path, without the received value', () => {
    const issues = issuesOf(user, { name: 'x', role: 's3cret', email: 's3cret', address: {} })
    expect(issues.sort((a, b) => String(a.path).localeCompare(String(b.path)))).toEqual([
      { path: ['address', 'zip'], message: 'Expected required property', code: 'invalid_type' },
      { path: ['email'], message: 'Expected string to match \'email\' format', code: 'invalid_string' },
      { path: ['name'], message: 'Expected string length greater or equal to 2', code: 'too_small' },
      { path: ['role'], message: 'Expected union value', code: 'invalid_union' }
    ])
  })

  test('accepts every root: primitive, array, record and optional', () => {
    expect(validate(c.number({ minimum: 1 }), '5')).toEqual({ success: true, data: 5 })
    expect(validate(c.array(c.number()), [1, '2'])).toEqual({ success: true, data: [1, 2] })
    expect(validate(c.record(c.string(), c.number()), { a: 1 })).toEqual({ success: true, data: { a: 1 } })
    expect(validate(c.optional(c.string()), undefined)).toEqual({ success: true, data: undefined })
    expect(issuesOf(c.string(), undefined)).toEqual([{ path: [], message: 'Expected string', code: 'invalid_type' }])
  })

  test('paths tell array indexes from numeric keys and decode escaped keys', () => {
    const schema = c.object({ list: c.array(c.object({ id: c.number() })), 'a/b~c': c.number(), map: c.record(c.string(), c.number()) })
    expect(issuesOf(schema, { list: [{ id: 1 }, { id: 'x' }], 'a/b~c': 'x', map: { 0: 'x' } }).map(({ path }) => path)).toEqual([
      ['list', 1, 'id'], ['a/b~c'], ['map', '0']
    ])
  })

  test('runs refines at the root, in objects, arrays and records, after the conversions', () => {
    const even = c.number({ refines: [(value: unknown) => (value as number) % 2 === 0 || 'must be even'] })
    const schema = c.object({ one: even, list: c.array(even), map: c.record(c.string(), even), skipped: c.optional(even) }, {
      refines: [(value: unknown) => (value as { one: number }).one < 10]
    })
    expect(validate(schema, { one: '2', list: [4], map: { a: 6 } }).success).toBe(true)
    expect(issuesOf(schema, { one: 11, list: [2, 3], map: { a: 5 } })).toEqual([
      { path: [], message: 'Invalid value', code: 'custom' },
      { path: ['one'], message: 'must be even', code: 'custom' },
      { path: ['list', 1], message: 'must be even', code: 'custom' },
      { path: ['map', 'a'], message: 'must be even', code: 'custom' }
    ])
  })

  test('uses custom_error and falls back to it in refines', () => {
    const schema = c.object({ a: c.string({ custom_error: 'a is wrong' }), b: c.string({ custom_error: 'b is wrong', refines: [() => false] }) })
    expect(issuesOf(schema, { a: {}, b: 'x' })).toEqual([{ path: ['a'], message: 'a is wrong', code: 'invalid_type' }])
    expect(issuesOf(schema, { a: '', b: 'x' })).toEqual([{ path: ['b'], message: 'b is wrong', code: 'custom' }])
  })

  test('drops a __proto__ key and keeps class instances by reference', () => {
    const file = new Blob(['x'])
    const result = validate(c.object({ file: c.any() }), JSON.parse('{"__proto__":{"admin":true},"file":null}'))
    expect(result.success && (result.data as { admin?: boolean }).admin).toBeUndefined()
    const kept = validate(c.object({ file: c.any() }), { file })
    expect(kept.success && (kept.data as { file: Blob }).file).toBe(file)
  })

  test('an error thrown by a refine is not reported as a validation failure', () => {
    const schema = c.string({ refines: [() => { throw new Error('refine bug') }] })
    expect(() => validate(schema, 'x')).toThrow('refine bug')
  })

  test('a refine may validate with the same schema', () => {
    let nested = 0
    const schema = c.number({ refines: [(value: unknown) => {
      if (value === 1) nested = (validate(schema, 2) as { data: number }).data
      return true
    }] })
    expect(validate(schema, 1)).toEqual({ success: true, data: 1 })
    expect(nested).toBe(2)
  })
})
