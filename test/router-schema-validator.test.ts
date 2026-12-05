import { describe, expect, test } from 'bun:test'
import { SchemaValidator, type AnySchema, type SchemaIssue } from '@asterflow/router'
import { z as zod3 } from 'zod'
import { z as zod4 } from 'zod4'
import * as zod4Subpath from 'zod/v4'
import * as zodMini from 'zod/v4-mini'

/** A Standard Schema written by hand, as a library other than zod would expose it. */
const even = {
  '~standard': {
    version: 1,
    vendor: 'custom',
    validate: (value: unknown) => (value as number) % 2 === 0 ? { value } : { issues: [{ message: 'odd', path: ['n', { key: 0 }] }] }
  }
} as const satisfies AnySchema

function issuesOf(schema: AnySchema, value: unknown): SchemaIssue[] {
  const result = SchemaValidator.validate(schema, value)
  if (result.success) throw new Error('expected a failure')
  return result.issues
}

describe('SchemaValidator.kind', () => {
  test('returns the vendor of a Standard Schema: zod 3, every zod 4 entry point, any other library', () => {
    expect([zod3.string(), zod4.string(), zod4Subpath.string(), zodMini.string()].map((schema) => SchemaValidator.kind(schema))).toEqual(['zod', 'zod', 'zod', 'zod'])
    expect(SchemaValidator.kind(even)).toBe('custom')
  })

  test.each([undefined, null, 'x', {}, { safeParse() {} }, { '~standard': {} }, () => {}])('refuses %p with the accepted forms in the message', (value) => {
    expect(() => SchemaValidator.kind(value)).toThrow(/Unsupported schema: expected a Standard Schema/)
    expect(() => SchemaValidator.validate(value as never, 1)).toThrow(TypeError)
  })
})

test('any Standard Schema validates, with `custom` when the library has no issue code', () => {
  expect(SchemaValidator.validate(even, 2)).toEqual({ success: true, data: 2 })
  expect(issuesOf(even, 3)).toEqual([{ path: ['n', 0], message: 'odd', code: 'custom' }])
})

test('an async Standard Schema is refused', () => {
  const async = { '~standard': { version: 1, vendor: 'custom', validate: async (value: unknown) => ({ value }) } } as const
  expect(() => SchemaValidator.validate(async, 1)).toThrow('Async schemas are not supported')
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

