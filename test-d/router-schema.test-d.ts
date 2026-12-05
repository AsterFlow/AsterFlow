import { Method, SchemaValidator, type AnySchema, type InferSchema, type SchemaIssue } from '@asterflow/router'
import { kfg } from '@asterflow/kfg'
import { c } from 'kfg'
import { describe, expect, test } from 'tstyche'
import { z } from 'zod'
import { z as z4 } from 'zod4'
import * as zodV4 from 'zod/v4'
import * as zodMini from 'zod/v4-mini'

/** Schema type the handler of a POST route receives. */
function schemaOf<const S extends AnySchema>(schema: S) {
  let received: InferSchema<S> | undefined
  new Method({ path: '/x' }).type('post').schema(schema).handler(({ schema: data, response }) => {
    received = data
    return response.success({})
  })
  return received!
}

describe('InferSchema', () => {
  test('zod 3: output of transforms, defaults and nested objects', () => {
    const schema = z.object({ id: z.string().transform(Number), role: z.enum(['a', 'b']).default('a'), nested: z.object({ tags: z.array(z.string()).optional() }) })
    expect<InferSchema<typeof schema>>().type.toBe<{ id: number, role: 'a' | 'b', nested: { tags?: string[] | undefined } }>()
    expect(schemaOf(schema).nested.tags).type.toBe<string[] | undefined>()
  })

  test('zod 4: package, subpath and mini', () => {
    const schema = z4.object({ id: z4.string().transform(Number), role: z4.enum(['a', 'b']).default('a'), nested: z4.object({ tags: z4.array(z4.string()).optional() }) })
    expect<InferSchema<typeof schema>>().type.toBe<{ id: number, role: 'a' | 'b', nested: { tags?: string[] | undefined } }>()
    expect(schemaOf(schema).id).type.toBe<number>()
    expect(schemaOf(zodV4.object({ a: zodV4.string() }))).type.toBe<{ a: string }>()
    expect(schemaOf(zodMini.object({ a: zodMini.optional(zodMini.string()) }))).type.toBe<{ a?: string | undefined }>()
  })

  test('kfg: object, optional, array, enum, record and nested shapes', () => {
    // kfg only infers the literals of an enum declared on its own, with `as const`.
    const role = c.enum(['user', 'admin'] as const)
    const schema = kfg(c.object({
      id: c.number(),
      email: c.optional(c.email()),
      role,
      tags: c.array(c.string()),
      address: c.object({ zip: c.string(), geo: c.optional(c.array(c.number())) }),
      meta: c.record(c.string(), c.boolean())
    }))
    expect<InferSchema<typeof schema>>().type.toBe<{
      id: number
      email?: string
      role: 'user' | 'admin'
      tags: string[]
      address: { zip: string, geo?: number[] }
      meta: { [x: string]: boolean }
    }>()
    expect(schemaOf(schema).address.geo).type.toBe<number[] | undefined>()
  })

  test('other values are not schemas', () => {
    expect(new Method().schema).type.not.toBeCallableWith({ id: 1 })
    expect(new Method().schema).type.not.toBeCallableWith({ id: c.string() })
    expect(new Method().schema).type.not.toBeCallableWith(c.string())
    expect(new Method().schema).type.not.toBeCallableWith({ parse() {}, safeParse() {} })
    expect<InferSchema<string>>().type.toBe<never>()
  })
})

test('SchemaValidator narrows its result', () => {
  const result = SchemaValidator.validate(z.string(), 1)
  if (result.success) expect(result.data).type.toBe<unknown>()
  else expect(result.issues).type.toBe<SchemaIssue[]>()
})
