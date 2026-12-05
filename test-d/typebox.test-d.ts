import { Method, type InferSchema } from '@asterflow/router'
import { describe, expect, test } from 'tstyche'
import { Type } from 'typebox'
import { z } from 'zod'

const Params = Type.Object({ id: Type.Integer() })
const Query = Type.Object({ page: Type.Number({ default: 1 }), q: Type.Optional(Type.String()) })
const Body = Type.Object({ title: Type.String(), tags: Type.Array(Type.String()) })

describe('TypeBox schemas', () => {
  test('InferSchema reads Static of a TypeBox schema and keeps zod as it was', () => {
    expect<InferSchema<typeof Body>>().type.toBe<{ title: string, tags: string[] }>()
    expect<InferSchema<z.ZodObject<{ a: z.ZodNumber }>>>().type.toBe<{ a: number }>()
  })

  test('infers params, query and body in the chain form', () => {
    new Method({ path: '/items/:id', type: 'post' })
      .params(Params)
      .query(Query)
      .schema(Body)
      .handler(({ params, query, schema, response }) => {
        expect(params).type.toBe<{ id: number }>()
        expect(query).type.toBe<{ page: number, q?: string }>()
        expect(schema).type.toBe<{ title: string, tags: string[] }>()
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
        expect(query).type.toBe<{ page: number, q?: string }>()
        expect(schema).type.toBe<{ title: string, tags: string[] }>()
        return response.success({})
      }
    })
  })

  test('mixes TypeBox and zod in one route', () => {
    new Method({ path: '/x', type: 'post' })
      .query(Query)
      .schema(z.object({ n: z.number() }))
      .handler(({ query, schema, response }) => {
        expect(query).type.toBe<{ page: number, q?: string }>()
        expect(schema).type.toBe<{ n: number }>()
        return response.success({})
      })
  })

  test('codecs give the decoded type', () => {
    const date = Type.Codec(Type.String()).Decode((value) => new Date(value)).Encode((value) => value.toISOString())
    new Method().query(Type.Object({ at: date })).handler(({ query, response }) => {
      expect(query).type.toBe<{ at: Date }>()
      return response.success({})
    })
  })

  test('plain objects are still refused', () => {
    expect(new Method().schema).type.not.toBeCallableWith({ type: 'object' })
    expect(new Method().params).type.not.toBeCallableWith({ foo: 1 })
  })
})
