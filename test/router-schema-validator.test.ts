import { describe, expect, test } from 'bun:test'
import { SchemaValidator, type AnySchema, type SchemaIssue } from '@asterflow/router'
import { c } from 'kfg'
import { z as zod3 } from 'zod'
import { z as zod4 } from 'zod4'
import * as zod4Subpath from 'zod/v4'
import * as zodMini from 'zod/v4-mini'

function issuesOf(schema: AnySchema, value: unknown): SchemaIssue[] {
  const result = SchemaValidator.validate(schema, value)
  if (result.success) throw new Error('expected a failure')
  return result.issues
}

describe('SchemaValidator.kind', () => {
  test('recognizes zod 3, every zod 4 entry point and kfg', () => {
    expect(SchemaValidator.kind(zod3.string())).toBe('zod3')
    expect(SchemaValidator.kind(zod4.string())).toBe('zod4')
    expect(SchemaValidator.kind(zod4Subpath.string())).toBe('zod4')
    expect(SchemaValidator.kind(zodMini.string())).toBe('zod4')
    expect(SchemaValidator.kind(c.string())).toBe('kfg')
  })

  test.each([undefined, null, 'x', {}, { id: c.string() }, { safeParse() {} }, { safeParse() {}, _def: {} }, () => {}])('refuses %p with the accepted forms in the message', (value) => {
    expect(() => SchemaValidator.kind(value)).toThrow(/Unsupported schema: expected a zod 3 or zod 4 schema .* or a kfg schema/)
    expect(() => SchemaValidator.validate(value as never, 1)).toThrow(TypeError)
  })
})

describe.each([['zod 3', zod3], ['zod 4', zod4 as unknown as typeof zod3]])('%s', (_name, z) => {
  test('returns the parsed output, with defaults and transforms, and keeps the input', () => {
    const schema = z.object({ name: z.string().trim(), age: z.number().default(18), tag: z.string().transform((tag) => tag.length) })
    const input = Object.freeze({ name: ' ana ', tag: 'abc', extra: 1 })
    expect(SchemaValidator.validate(schema, input)).toEqual({ success: true, data: { name: 'ana', age: 18, tag: 3 } })
  })

  test('reports path, message and code of every failure', () => {
    const schema = z.object({ items: z.array(z.object({ id: z.number() })), age: z.number().refine((age) => age > 1, 'too young') })
    const issues = issuesOf(schema, { items: [{ id: 1 }, { id: 'x' }], age: 0 })
    expect(issues.map(({ path, code }) => ({ path, code }))).toEqual([
      { path: ['items', 1, 'id'], code: 'invalid_type' },
      { path: ['age'], code: 'custom' }
    ])
    expect(issues[1]!.message).toBe('too young')
    expect(Object.keys(issues[0]!).sort()).toEqual(['code', 'message', 'path'])
  })

  test('never repeats the received value', () => {
    const schema = z.object({ role: z.enum(['user', 'guest']), key: z.literal('k'), id: z.string().email() })
    expect(JSON.stringify(issuesOf(schema, { role: 's3cret$&', key: 's3cret$&', id: 's3cret$&' }))).not.toContain('s3cret')
  })

  test('refuses async refinements instead of accepting the value', () => {
    expect(() => SchemaValidator.validate(z.string().refine(async () => false), 'x')).toThrow()
  })
})

test('a symbol in a zod path becomes text', () => {
  const schema = zod4.any().superRefine((_value, context) => { context.addIssue({ code: 'custom', message: 'no', path: [Symbol('s')] }) })
  expect(issuesOf(schema, 1)).toEqual([{ path: ['Symbol(s)'], message: 'no', code: 'custom' }])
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
    expect(SchemaValidator.validate(user, input)).toEqual({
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
    expect(SchemaValidator.validate(c.number({ minimum: 1 }), '5')).toEqual({ success: true, data: 5 })
    expect(SchemaValidator.validate(c.array(c.number()), [1, '2'])).toEqual({ success: true, data: [1, 2] })
    expect(SchemaValidator.validate(c.record(c.string(), c.number()), { a: 1 })).toEqual({ success: true, data: { a: 1 } })
    expect(SchemaValidator.validate(c.optional(c.string()), undefined)).toEqual({ success: true, data: undefined })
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
    expect(SchemaValidator.validate(schema, { one: '2', list: [4], map: { a: 6 } }).success).toBe(true)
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
    const result = SchemaValidator.validate(c.object({ file: c.any() }), JSON.parse('{"__proto__":{"admin":true},"file":null}'))
    expect(result.success && (result.data as { admin?: boolean }).admin).toBeUndefined()
    const kept = SchemaValidator.validate(c.object({ file: c.any() }), { file })
    expect(kept.success && (kept.data as { file: Blob }).file).toBe(file)
  })

  test('an error thrown by a refine is not reported as a validation failure', () => {
    const schema = c.string({ refines: [() => { throw new Error('refine bug') }] })
    expect(() => SchemaValidator.validate(schema, 'x')).toThrow('refine bug')
  })

  test('a refine may validate with the same schema', () => {
    let nested = 0
    const schema = c.number({ refines: [(value: unknown) => {
      if (value === 1) nested = (SchemaValidator.validate(schema, 2) as { data: number }).data
      return true
    }] })
    expect(SchemaValidator.validate(schema, 1)).toEqual({ success: true, data: 1 })
    expect(nested).toBe(2)
  })
})
