import { Method, type InferSchema } from '@asterflow/router'
import { describe, expect, test } from 'tstyche'
import { z } from 'zod'
import { z as z4 } from 'zod4'

const Params = z.object({ id: z.coerce.number() })
const Query = z.object({ page: z.coerce.number().default(1), q: z.string().optional() })
const Body = z.object({ title: z.string().transform((title) => title.length), tags: z.array(z.string()) })

describe('zod schemas', () => {
  test('InferSchema reads the output type of zod 3 and zod 4', () => {
    expect<InferSchema<typeof Body>>().type.toBe<{ title: number, tags: string[] }>()
    expect<InferSchema<z4.ZodObject<{ a: z4.ZodDefault<z4.ZodNumber> }>>>().type.toBe<{ a: number }>()
  })

  test('infers params, query and body in the chain form', () => {
    new Method({ path: '/items/:id', type: 'post' })
      .params(Params)
      .query(Query)
      .schema(Body)
      .handler(({ params, query, schema, response }) => {
        expect(params).type.toBe<{ id: number }>()
        expect(query).type.toBe<{ page: number, q?: string | undefined }>()
        expect(schema).type.toBe<{ title: number, tags: string[] }>()
        return response.success({})
      })
  })

  test('infers params, query and body in the options form', () => {
    new Method({
      path: '/items/:id',
      type: 'post',
      params: Params,
      query: Query,
      schema: Body,
      handler: ({ params, query, schema, response }) => {
        expect(params).type.toBe<{ id: number }>()
        expect(query).type.toBe<{ page: number, q?: string | undefined }>()
        expect(schema).type.toBe<{ title: number, tags: string[] }>()
        return response.success({})
      }
    })
  })

  test('plain objects are refused', () => {
    expect(new Method().schema).type.not.toBeCallableWith({ foo: 1 })
    expect(new Method().query).type.not.toBeCallableWith({ type: 'object' })
  })
})
