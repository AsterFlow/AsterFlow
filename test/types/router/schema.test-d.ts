import { Method, validate, type AnySchema, type InferSchema, type SchemaIssue } from '@asterflow/router'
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

  test('other values are not schemas', () => {
    expect(new Method().schema).type.not.toBeCallableWith({ id: 1 })
    expect(new Method().schema).type.not.toBeCallableWith({ id: z.string() })
    expect(new Method().schema).type.not.toBeCallableWith({ type: 'string' })
    expect(new Method().schema).type.not.toBeCallableWith({ parse() {}, safeParse() {} })
    expect<InferSchema<string>>().type.toBe<never>()
  })
})

test('validate narrows its result', () => {
  const result = validate(z.string(), 1)
  if (result.success) expect(result.data).type.toBe<unknown>()
  else expect(result.issues).type.toBe<SchemaIssue[]>()
})
