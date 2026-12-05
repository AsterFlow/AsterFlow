import { Method, Middleware } from '@asterflow/router'
import { kfg } from '@asterflow/kfg'
import { c } from 'kfg'
import { describe, expect, test } from 'tstyche'
import { z } from 'zod'
import { z as z4 } from 'zod4'

describe('Method.query() and Method.params() type inference', () => {
  test('infers query and params with zod 3 (including fs routes without path)', () => {
    new Method()
      .params(z.object({ id: z.coerce.number().int().positive() }))
      .query(z.object({ variant: z.enum(['processed', 'thumbnail']).default('processed') }))
      .handler(({ params, query, response }) => {
        expect(params).type.toBe<{ id: number }>()
        expect(query).type.toBe<{ variant: 'processed' | 'thumbnail' }>()
        return response.success({ params, query })
      })
  })

  test('infers query, params and body schema together with zod 4 and kfg', () => {
    const z4Params = z4.object({ id: z4.coerce.number() })
    const kfgQuery = kfg(c.object({ active: c.boolean() }))
    const bodySchema = z.object({ title: z.string() })

    new Method()
      .type(Method.PATCH)
      .params(z4Params)
      .query(kfgQuery)
      .schema(bodySchema)
      .handler(({ params, query, schema, response }) => {
        expect(params).type.toBe<{ id: number }>()
        expect(query).type.toBe<{ active: boolean }>()
        expect(schema).type.toBe<{ title: string }>()
        return response.success({})
      })
  })

  test('infers query and params passed via constructor options', () => {
    new Method({
      path: '/items/:id',
      params: z.object({ id: z.coerce.number() }),
      query: z.object({ page: z.coerce.number().default(1) })
    }).handler(({ params, query, response }) => {
      expect(params).type.toBe<{ id: number }>()
      expect(query).type.toBe<{ page: number }>()
      return response.success({})
    })
  })

  test('keeps middleware next({ query }) typed when .query() is not called', () => {
    const mw = new Middleware({
      name: 'customQuery',
      onRun: ({ next }) => next({ query: { q: 'abc' } })
    })

    new Method().use(mw).handler(({ query, response }) => {
      expect(query).type.toBe<{ q: string }>()
      return response.success(query)
    })
  })
})
