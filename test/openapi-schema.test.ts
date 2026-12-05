import { describe, expect, test } from 'bun:test'
import { kfg, type KfgSchema } from '@asterflow/kfg'
import { c } from 'kfg'
import { z } from 'zod'
import { z as bundled4 } from 'zod/v4'
import { z as z4 } from 'zod4'
import { SchemaConverter } from '../plugins/openapi/src/controllers/SchemaConverter'
import type { JsonSchema } from '../plugins/openapi/src/types/openapi'

const convert = (schema: unknown) => new SchemaConverter().convert(schema)

enum Numeric { A = 1, B = 2 }
enum Text { A = 'a', B = 'b' }
enum Mixed { A = 'a', B = 2 }

describe('SchemaConverter: zod v3 primitives', () => {
  test('string checks', () => {
    expect(convert(z.string().email())).toEqual({ type: 'string', format: 'email' })
    expect(convert(z.string().url())).toEqual({ type: 'string', format: 'uri' })
    expect(convert(z.string().uuid())).toEqual({ type: 'string', format: 'uuid' })
    expect(convert(z.string().datetime())).toEqual({ type: 'string', format: 'date-time' })
    expect(convert(z.string().date())).toEqual({ type: 'string', format: 'date' })
    expect(convert(z.string().time())).toEqual({ type: 'string', format: 'time' })
    expect(convert(z.string().duration())).toEqual({ type: 'string', format: 'duration' })
    expect(convert(z.string().ip({ version: 'v4' }))).toEqual({ type: 'string', format: 'ipv4' })
    expect(convert(z.string().ip({ version: 'v6' }))).toEqual({ type: 'string', format: 'ipv6' })
    expect(convert(z.string().ip())).toEqual({ type: 'string', anyOf: [{ format: 'ipv4' }, { format: 'ipv6' }] })
    expect(convert(z.string().min(1).max(5))).toEqual({ type: 'string', minLength: 1, maxLength: 5 })
    expect(convert(z.string().length(3))).toEqual({ type: 'string', minLength: 3, maxLength: 3 })
    expect(convert(z.string().base64())).toEqual({ type: 'string', contentEncoding: 'base64' })
    expect(convert(z.string().regex(/^a+$/))).toEqual({ type: 'string', pattern: '^a+$' })
    expect(convert(z.string().trim())).toEqual({ type: 'string' })
    expect(convert(z.string().startsWith('a.b').endsWith('(x)').includes('[y]'))).toEqual({
      type: 'string',
      allOf: [{ pattern: '^a\\.b' }, { pattern: '\\(x\\)$' }, { pattern: '\\[y\\]' }]
    })
    // Checks without an equivalent in JSON Schema are ignored.
    for (const schema of [z.string().cuid(), z.string().cuid2(), z.string().ulid(), z.string().emoji(), z.string().nanoid()]) {
      expect(convert(schema)).toEqual({ type: 'string' })
    }
  })

  test('patterns compile as Unicode ECMA-262 regexes (Ajv default)', () => {
    const literals = ['a-b', 'x/y', 'a.b*c+?^$', '{}[]()|', 'back\\slash', '-/-']
    for (const literal of literals) {
      const result = convert(z.string().startsWith(literal).endsWith(literal).includes(literal))
      for (const { pattern } of result.allOf as { pattern: string }[]) {
        const regex = new RegExp(pattern, 'u')
        expect(regex.test(`${literal}${literal}`)).toBe(true)
      }
    }
    expect(SchemaConverter.escapeRegex('a-b/c')).toBe('a-b/c')
  })

  test('regex flags that change meaning are reported', () => {
    const converter = new SchemaConverter()
    expect(converter.convert(z.string().regex(/abc/i))).toEqual({ type: 'string', pattern: 'abc' })
    expect(converter.convert(z.string().regex(/^a$/ms))).toEqual({ type: 'string', pattern: '^a$' })
    expect(converter.convert(z.string().regex(/a/gu))).toEqual({ type: 'string', pattern: 'a' })
    expect(converter.warnings).toEqual([
      'Regex flags "i" are not representable in a JSON Schema pattern; /abc/ is documented without them',
      'Regex flags "ms" are not representable in a JSON Schema pattern; /^a$/ is documented without them'
    ])
  })

  test('number checks', () => {
    expect(convert(z.number())).toEqual({ type: 'number' })
    expect(convert(z.number().int().gte(1).lte(9))).toEqual({ type: 'integer', minimum: 1, maximum: 9 })
    expect(convert(z.number().gt(0).lt(10).multipleOf(2))).toEqual({ type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 10, multipleOf: 2 })
    expect(convert(z.number().finite())).toEqual({ type: 'number' })
    expect(convert(z.bigint())).toEqual({ type: 'integer', format: 'int64' })
  })

  test('scalars', () => {
    expect(convert(z.boolean())).toEqual({ type: 'boolean' })
    expect(convert(z.date())).toEqual({ type: 'string', format: 'date-time' })
    expect(convert(z.null())).toEqual({ type: 'null' })
    expect(convert(z.undefined())).toEqual({ not: {} })
    expect(convert(z.never())).toEqual({ not: {} })
    expect(convert(z.any())).toEqual({})
    expect(convert(z.unknown())).toEqual({})
    expect(convert(z.void())).toEqual({})
  })

  test('literals and enums', () => {
    expect(convert(z.literal('a'))).toEqual({ type: 'string', const: 'a' })
    expect(convert(z.literal(1))).toEqual({ type: 'number', const: 1 })
    expect(convert(z.literal(true))).toEqual({ type: 'boolean', const: true })
    expect(convert(z.literal(null))).toEqual({ type: 'null' })
    expect(convert(z.enum(['a', 'b']))).toEqual({ type: 'string', enum: ['a', 'b'] })
    expect(convert(z.nativeEnum(Numeric))).toEqual({ type: 'number', enum: [1, 2] })
    expect(convert(z.nativeEnum(Text))).toEqual({ type: 'string', enum: ['a', 'b'] })
    expect(convert(z.nativeEnum(Mixed))).toEqual({ type: ['string', 'number'], enum: ['a', 2] })
  })

  test('empty enums accept nothing and warn', () => {
    const converter = new SchemaConverter()
    expect(converter.convert(z.nativeEnum({}))).toEqual({ not: {} })
    expect(converter.warnings).toEqual(['Empty enum documented as `{ not: {} }` (accepts no value)'])
    expect(SchemaConverter.enumSchema([])).toEqual({ not: {} })
  })
})

describe('SchemaConverter: zod v3 composites', () => {
  test('objects', () => {
    const shape = { a: z.string(), b: z.number().optional(), c: z.string().default('x') }
    expect(convert(z.object(shape))).toEqual({
      type: 'object',
      properties: { a: { type: 'string' }, b: { type: 'number' }, c: { type: 'string', default: 'x' } },
      required: ['a']
    })
    expect(convert(z.object({ a: z.string() }).strict())).toEqual({
      type: 'object', properties: { a: { type: 'string' } }, required: ['a'], additionalProperties: false
    })
    expect(convert(z.object({}).passthrough())).toEqual({ type: 'object', properties: {} })
    expect(convert(z.object({}).strip())).toEqual({ type: 'object', properties: {} })
    expect(convert(z.object({}).catchall(z.number()))).toEqual({ type: 'object', properties: {}, additionalProperties: { type: 'number' } })
  })

  test('arrays, tuples, sets and maps', () => {
    expect(convert(z.array(z.string()).min(1).max(3))).toEqual({ type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3 })
    expect(convert(z.array(z.number()).length(2))).toEqual({ type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 })
    expect(convert(z.tuple([z.string(), z.number()]))).toEqual({
      type: 'array', prefixItems: [{ type: 'string' }, { type: 'number' }], items: false, minItems: 2, maxItems: 2
    })
    expect(convert(z.tuple([z.string()]).rest(z.boolean()))).toEqual({
      type: 'array', prefixItems: [{ type: 'string' }], items: { type: 'boolean' }, minItems: 1
    })
    expect(convert(z.set(z.string()).min(1).max(4))).toEqual({ type: 'array', uniqueItems: true, items: { type: 'string' }, minItems: 1, maxItems: 4 })
    expect(convert(z.set(z.string()))).toEqual({ type: 'array', uniqueItems: true, items: { type: 'string' } })
    expect(convert(z.map(z.string(), z.number()))).toEqual({
      type: 'array',
      items: { type: 'array', prefixItems: [{ type: 'string' }, { type: 'number' }], minItems: 2, maxItems: 2 }
    })
  })

  test('unions, intersections and records', () => {
    expect(convert(z.union([z.string(), z.number()]))).toEqual({ anyOf: [{ type: 'string' }, { type: 'number' }] })
    expect(convert(z.discriminatedUnion('k', [z.object({ k: z.literal('a') }), z.object({ k: z.literal('b') })]))).toEqual({
      oneOf: [
        { type: 'object', properties: { k: { type: 'string', const: 'a' } }, required: ['k'] },
        { type: 'object', properties: { k: { type: 'string', const: 'b' } }, required: ['k'] }
      ]
    })
    expect(convert(z.intersection(z.object({ a: z.string() }), z.object({ b: z.number() })))).toEqual({
      allOf: [
        { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
        { type: 'object', properties: { b: { type: 'number' } }, required: ['b'] }
      ]
    })
    expect(convert(z.record(z.number()))).toEqual({ type: 'object', additionalProperties: { type: 'number' } })
    expect(convert(z.record(z.enum(['a', 'b']), z.number()))).toEqual({
      type: 'object', additionalProperties: { type: 'number' }, propertyNames: { type: 'string', enum: ['a', 'b'] }
    })
    expect(convert(z.record(z.string().min(2), z.number()))).toEqual({
      type: 'object', additionalProperties: { type: 'number' }, propertyNames: { type: 'string', minLength: 2 }
    })
  })

  test('wrappers', () => {
    expect(convert(z.string().optional())).toEqual({ type: 'string' })
    expect(convert(z.string().nullable())).toEqual({ type: ['string', 'null'] })
    expect(convert(z.enum(['a']).nullable())).toEqual({ anyOf: [{ type: 'string', enum: ['a'] }, { type: 'null' }] })
    expect(convert(z.object({}).nullable())).toEqual({ type: ['object', 'null'], properties: {} })
    expect(convert(z.union([z.string(), z.number()]).nullable())).toEqual({ anyOf: [{ anyOf: [{ type: 'string' }, { type: 'number' }] }, { type: 'null' }] })
    let calls = 0
    expect(convert(z.number().default(() => ++calls))).toEqual({ type: 'number', default: 1 })
    expect(convert(z.string().catch('x'))).toEqual({ type: 'string' })
    expect(convert(z.string().readonly())).toEqual({ type: 'string' })
    expect(convert(z.string().brand('Id'))).toEqual({ type: 'string' })
    expect(convert(z.promise(z.string()))).toEqual({ type: 'string' })
    expect(convert(z.string().refine((value) => value.length > 0))).toEqual({ type: 'string' })
    expect(convert(z.string().transform((value) => value.length))).toEqual({ type: 'string' })
    expect(convert(z.preprocess((value) => value, z.number()))).toEqual({ type: 'number' })
    expect(convert(z.string().pipe(z.string().email()))).toEqual({ type: 'string' })
    expect(convert(z.string().describe('Name'))).toEqual({ type: 'string', description: 'Name' })
  })

  test('lazy schemas', () => {
    interface Node { name: string, children: Node[] }
    const NodeSchema: z.ZodType<Node> = z.lazy(() => z.object({ name: z.string(), children: z.array(NodeSchema) }))
    const components: Record<string, JsonSchema> = {}
    const converter = new SchemaConverter({ components })
    expect(converter.convert(NodeSchema)).toEqual({ $ref: '#/components/schemas/Lazy1' })
    expect(converter.convert(NodeSchema)).toEqual({ $ref: '#/components/schemas/Lazy1' })
    expect(components.Lazy1).toEqual({
      type: 'object',
      properties: { name: { type: 'string' }, children: { type: 'array', items: { $ref: '#/components/schemas/Lazy1' } } },
      required: ['name', 'children']
    })

    const plain = z.lazy(() => z.string())
    expect(converter.convert(plain)).toEqual({ type: 'string' })
    expect(converter.convert(plain)).toEqual({ type: 'string' })
    expect(Object.keys(components)).toEqual(['Lazy1'])
  })
})

describe.each([['zod 4', z4], ['zod/v4 of zod 3.25', bundled4 as unknown as typeof z4]])('SchemaConverter: %s', (_name, v4) => {
  test('strings', () => {
    expect(convert(v4.email())).toEqual({ type: 'string', format: 'email' })
    expect(convert(v4.string().email().min(3))).toEqual({ type: 'string', format: 'email', minLength: 3 })
    expect(convert(v4.url())).toEqual({ type: 'string', format: 'uri' })
    expect(convert(v4.uuid())).toEqual({ type: 'string', format: 'uuid' })
    expect(convert(v4.guid())).toEqual({ type: 'string', format: 'uuid' })
    expect(convert(v4.iso.datetime())).toEqual({ type: 'string', format: 'date-time' })
    expect(convert(v4.iso.date())).toEqual({ type: 'string', format: 'date' })
    expect(convert(v4.ipv4())).toEqual({ type: 'string', format: 'ipv4' })
    expect(convert(v4.ipv6())).toEqual({ type: 'string', format: 'ipv6' })
    expect(convert(v4.base64())).toEqual({ type: 'string', contentEncoding: 'base64' })
    expect(convert(v4.string().length(3))).toEqual({ type: 'string', minLength: 3, maxLength: 3 })
    expect(convert(v4.string().min(1).max(5).regex(/^a+$/))).toEqual({ type: 'string', minLength: 1, maxLength: 5, pattern: '^a+$' })
    expect(convert(v4.string().startsWith('a.b').endsWith('(x)').includes('[y]'))).toEqual({
      type: 'string', allOf: [{ pattern: '^a\\.b' }, { pattern: '\\(x\\)$' }, { pattern: '\\[y\\]' }]
    })
    expect(convert(v4.string().trim())).toEqual({ type: 'string' })
    expect(convert(v4.cuid2())).toEqual({ type: 'string' })
    expect(convert(v4.templateLiteral(['v', v4.number().int()])).type).toBe('string')
    expect(convert(v4.file())).toEqual({ type: 'string', contentMediaType: 'application/octet-stream' })
  })

  test('numbers and scalars', () => {
    expect(convert(v4.number().gt(0).lte(10).multipleOf(2))).toEqual({ type: 'number', exclusiveMinimum: 0, maximum: 10, multipleOf: 2 })
    expect(convert(v4.int().min(1))).toEqual({ type: 'integer', minimum: 1 })
    expect(convert(v4.number().int())).toEqual({ type: 'integer' })
    expect(convert(v4.float32())).toEqual({ type: 'number' })
    expect(convert(v4.bigint())).toEqual({ type: 'integer', format: 'int64' })
    expect(convert(v4.boolean())).toEqual({ type: 'boolean' })
    expect(convert(v4.date())).toEqual({ type: 'string', format: 'date-time' })
    expect(convert(v4.null())).toEqual({ type: 'null' })
    expect(convert(v4.undefined())).toEqual({ not: {} })
    expect(convert(v4.never())).toEqual({ not: {} })
    for (const schema of [v4.any(), v4.unknown(), v4.void()]) expect(convert(schema)).toEqual({})
  })

  test('literals and enums', () => {
    expect(convert(v4.literal('a'))).toEqual({ type: 'string', const: 'a' })
    expect(convert(v4.literal(['a', 2]))).toEqual({ type: ['string', 'number'], enum: ['a', 2] })
    expect(convert(v4.literal(['a', null]))).toEqual({ anyOf: [{ type: 'string', const: 'a' }, { type: 'null' }] })
    expect(convert(v4.literal(undefined))).toEqual({ not: {} })
    expect(convert(v4.enum(['a', 'b']))).toEqual({ type: 'string', enum: ['a', 'b'] })
    expect(convert(v4.enum(Numeric))).toEqual({ type: 'number', enum: [1, 2] })
  })

  test('objects, records and collections', () => {
    expect(convert(v4.object({ a: v4.string(), b: v4.number().optional(), c: v4.string().default('x') }))).toEqual({
      type: 'object',
      properties: { a: { type: 'string' }, b: { type: 'number' }, c: { type: 'string', default: 'x' } },
      required: ['a']
    })
    expect(convert(v4.strictObject({ a: v4.string() }))).toEqual({ type: 'object', properties: { a: { type: 'string' } }, required: ['a'], additionalProperties: false })
    expect(convert(v4.looseObject({}))).toEqual({ type: 'object', properties: {}, additionalProperties: {} })
    expect(convert(v4.object({}).catchall(v4.number()))).toEqual({ type: 'object', properties: {}, additionalProperties: { type: 'number' } })
    expect(convert(v4.record(v4.string(), v4.number()))).toEqual({ type: 'object', additionalProperties: { type: 'number' } })
    expect(convert(v4.record(v4.enum(['a', 'b']), v4.number()))).toEqual({ type: 'object', additionalProperties: { type: 'number' }, propertyNames: { type: 'string', enum: ['a', 'b'] } })
    expect(convert(v4.array(v4.string()).min(1).max(3))).toEqual({ type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3 })
    expect(convert(v4.array(v4.string()).length(2))).toEqual({ type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 2 })
    for (const [schema, minItems] of [
      [v4.tuple([v4.string(), v4.number().optional()]), 1],
      [v4.tuple([v4.string().optional(), v4.number()]), 2],
      [v4.tuple([v4.string(), v4.number().default(1)], v4.string()), 1],
      [v4.tuple([v4.string().optional()]), 0]
    ] as const) {
      expect(convert(schema).minItems).toBe(minItems)
      // zod/v4 of zod 3.25 refuses `[]` even when every item is optional.
      if (minItems > 0 || v4 === z4) expect(schema.safeParse(['a', 1].slice(0, minItems)).success).toBe(true)
    }
    // zod 3 refuses `['a']` here.
    expect(convert(z.tuple([z.string(), z.number().optional()])).minItems).toBe(2)
    expect(convert(v4.tuple([v4.string()], v4.number()))).toEqual({ type: 'array', prefixItems: [{ type: 'string' }], items: { type: 'number' }, minItems: 1 })
    expect(convert(v4.set(v4.string()).size(2))).toEqual({ type: 'array', uniqueItems: true, items: { type: 'string' }, minItems: 2, maxItems: 2 })
    expect(convert(v4.map(v4.string(), v4.number())).type).toBe('array')
  })

  test('unions, wrappers, transforms and descriptions', () => {
    expect(convert(v4.union([v4.string(), v4.number()]))).toEqual({ anyOf: [{ type: 'string' }, { type: 'number' }] })
    expect(convert(v4.discriminatedUnion('k', [v4.object({ k: v4.literal('a') }), v4.object({ k: v4.literal('b') })])).oneOf).toHaveLength(2)
    expect(convert(v4.intersection(v4.object({}), v4.object({})))).toEqual({ allOf: [{ type: 'object', properties: {} }, { type: 'object', properties: {} }] })
    expect(convert(v4.string().nullable())).toEqual({ type: ['string', 'null'] })
    for (const schema of [v4.string().optional(), v4.string().readonly(), v4.string().catch('x'), v4.string().brand('Id'), v4.nonoptional(v4.string().optional()), v4.promise(v4.string())]) {
      expect(convert(schema)).toEqual({ type: 'string' })
    }
    expect(convert(v4.string().refine((value) => value.length > 0))).toEqual({ type: 'string' })
    expect(convert(v4.string().transform((value) => value.length))).toEqual({ type: 'string' })
    expect(convert(v4.preprocess((value) => value, v4.number()))).toEqual({ type: 'number' })
    expect(convert(v4.transform((value) => value))).toEqual({})
    expect(convert(v4.prefault(v4.string(), 'x'))).toEqual({ type: 'string', default: 'x' })
    expect(convert(v4.string().describe('Name'))).toEqual({ type: 'string', description: 'Name' })
  })

  test('recursive objects (getters, without z.lazy) become a component', () => {
    const Node = v4.object({ name: v4.string(), get children() { return v4.array(Node) } })
    const components: Record<string, JsonSchema> = {}
    const converter = new SchemaConverter({ components })
    expect(converter.convert(Node)).toEqual({ $ref: '#/components/schemas/Lazy1' })
    expect(converter.convert(Node)).toEqual({ $ref: '#/components/schemas/Lazy1' })
    expect(components).toEqual({
      Lazy1: {
        type: 'object',
        properties: { name: { type: 'string' }, children: { type: 'array', items: { $ref: '#/components/schemas/Lazy1' } } },
        required: ['name', 'children']
      }
    })
    expect(convert(v4.lazy(() => v4.string()))).toEqual({ type: 'string' })
  })

  test('isRequired, including schemas that throw on undefined', () => {
    const converter = new SchemaConverter()
    const trim = (value: unknown) => (value as string).trim()
    expect(converter.isRequired(v4.string())).toBe(true)
    expect(converter.isRequired(v4.string().optional())).toBe(false)
    expect(converter.isRequired(v4.string().default('x'))).toBe(false)
    expect(converter.isRequired(v4.string().optional().transform(async (value) => value))).toBe(false)
    expect(converter.isRequired(v4.preprocess(trim, v4.string().optional()))).toBe(false)
  })

  test('types without a JSON form are reported', () => {
    const converter = new SchemaConverter()
    expect(converter.convert(v4.symbol())).toEqual({})
    expect(converter.convert(v4.custom())).toEqual({})
    expect(converter.warnings).toEqual(['Unsupported zod type: ZodSymbol', 'Unsupported zod type: ZodCustom'])
  })
})

describe('SchemaConverter: c (kfg)', () => {
  const convert = (schema: KfgSchema) => new SchemaConverter().convert(kfg(schema))

  test('keeps the JSON Schema keywords and drops the kfg metadata', () => {
    expect(convert(c.string({ minLength: 1, maxLength: 5, description: 'Name', refines: [() => true], custom_error: 'no', important: true, prop: 'NAME' }))).toEqual({ type: 'string', minLength: 1, maxLength: 5, description: 'Name' })
    expect(convert(c.email())).toEqual({ type: 'string', format: 'email' })
    expect(convert(c.date())).toEqual({ type: 'string', format: 'date-time' })
    expect(convert(c.number({ minimum: 1, multipleOf: 2 }))).toEqual({ type: 'number', minimum: 1, multipleOf: 2 })
    expect(convert(c.random({ max: 5 }))).toEqual({ type: 'number' })
    expect(convert(c.createms())).toEqual({ type: 'number' })
    expect(convert(c.boolean())).toEqual({ type: 'boolean' })
    expect(convert(c.any())).toEqual({})
  })

  test('objects: optional and defaulted properties are not required', () => {
    expect(convert(c.object({ a: c.string(), b: c.optional(c.number()), port: c.port({ default: 80 }) }, { additionalProperties: false }))).toEqual({
      type: 'object',
      properties: { a: { type: 'string' }, b: { type: 'number' }, port: { type: 'number', minimum: 0, maximum: 65535, default: 80 } },
      required: ['a'],
      additionalProperties: false
    })
    expect(convert(c.object({ b: c.optional(c.number()) }))).toEqual({ type: 'object', properties: { b: { type: 'number' } } })
  })

  test('enums, arrays and records', () => {
    expect(convert(c.enum(['a', 'b']))).toEqual({ type: 'string', enum: ['a', 'b'] })
    expect(convert(c.array(c.string(), { minItems: 1 }))).toEqual({ type: 'array', items: { type: 'string' }, minItems: 1 })
    expect(convert(c.record(c.string(), c.number()))).toEqual({ type: 'object', additionalProperties: { type: 'number' } })
    expect(convert(c.record(c.string({ pattern: '^x-' }), c.number()))).toEqual({ type: 'object', patternProperties: { '^x-': { type: 'number' } } })
  })

  test('TypeBox schemas nested in a c schema', () => {
    const kind = Symbol.for('TypeBox.Kind')
    const nested = (schema: Record<string, unknown>) => convert({ [kind]: 'Any', ...schema } as never)
    expect(nested({ type: 'Date' })).toEqual({ type: 'string', format: 'date-time' })
    expect(nested({ type: 'bigint' })).toEqual({ type: 'integer', format: 'int64' })
    expect(nested({ type: 'array', items: [{ type: 'string' }] })).toEqual({ type: 'array', prefixItems: [{ type: 'string' }], items: false })
    expect(nested({ anyOf: [{ type: 'string' }, { type: 'null' }] })).toEqual({ anyOf: [{ type: 'string' }, { type: 'null' }] })
    expect(nested({ allOf: [{ type: 'string' }], not: { const: 'x' } })).toEqual({ allOf: [{ type: 'string' }], not: { const: 'x' } })
    expect(nested({ type: 'object', additionalProperties: { type: 'string' } })).toEqual({ type: 'object', additionalProperties: { type: 'string' } })
  })

  test('does not change the schema and isRequired follows its default', () => {
    const schema = kfg(c.object({ a: c.string({ default: 'x' }) }))
    const before = JSON.stringify(schema)
    convert(schema)
    expect(JSON.stringify(schema)).toBe(before)
    const converter = new SchemaConverter()
    expect(converter.isRequired(kfg(c.string()))).toBe(true)
    expect(converter.isRequired(kfg(c.string({ default: 'x' })))).toBe(false)
  })
})

describe('SchemaConverter: misc', () => {
  test('unsupported inputs return {} with warnings', () => {
    const converter = new SchemaConverter()
    expect(converter.convert(z.function())).toEqual({})
    expect(converter.convert(z.symbol())).toEqual({})
    expect(converter.convert(z.literal(Symbol.for('x')))).toEqual({})
    expect(converter.convert({})).toEqual({})
    expect(converter.convert(null)).toEqual({})
    expect(converter.convert({})).toEqual({})
    expect(converter.warnings).toEqual([
      'Unsupported zod type: ZodFunction',
      'Unsupported zod type: ZodSymbol',
      'Unsupported literal type: symbol',
      'Unknown schema type; pass `convertSchema` to document it'
    ])
  })

  test('custom hook wins (as a copy), undefined falls back', () => {
    const shared: JsonSchema = { type: 'string', title: 'X' }
    const converter = new SchemaConverter({ custom: (schema) => schema === 'x' ? shared : undefined })
    const result = converter.convert('x')
    expect(result).toEqual({ type: 'string', title: 'X' })
    expect(result).not.toBe(shared)
    expect(converter.convert(z.boolean())).toEqual({ type: 'boolean' })
  })

  test('isRequired', () => {
    const converter = new SchemaConverter()
    expect(converter.isRequired(z.string())).toBe(true)
    expect(converter.isRequired(z.string().optional())).toBe(false)
    expect(converter.isRequired(z.string().default('x'))).toBe(false)
    expect(converter.isRequired({})).toBe(true)
    expect(converter.isRequired(null)).toBe(true)
    expect(converter.warnings).toEqual([])
  })

  test('isRequired survives schemas that throw on undefined', async () => {
    const converter = new SchemaConverter()
    const trim = (value: unknown) => (value as string).trim()
    const asyncRefine = z.string().refine(async () => true)
    // Throws synchronously in `safeParse(undefined)`: the shape decides.
    expect(() => z.preprocess(trim, z.string()).safeParse(undefined)).toThrow()
    expect(() => asyncRefine.safeParse('x')).toThrow('Async')

    expect(converter.isRequired(z.preprocess(trim, z.string()))).toBe(true)
    expect(converter.isRequired(z.preprocess(trim, z.string()).optional())).toBe(false)
    expect(converter.isRequired(z.preprocess(trim, z.string().optional()))).toBe(false)
    expect(converter.isRequired(z.string().transform(async (value) => value).optional())).toBe(false)
    expect(converter.isRequired(z.string().optional().transform(async (value) => value))).toBe(false)
    expect(converter.isRequired(z.string().default('x').pipe(z.string().refine(async () => true)))).toBe(false)
    expect(converter.isRequired(z.string().catch('x').refine(async () => true))).toBe(false)
    expect(converter.isRequired(z.preprocess(trim, z.string()))).toBe(true)
    expect(converter.warnings).toEqual(['Could not determine whether a schema is optional (it threw on `undefined`); assumed required'])

    const object = z.object({ a: z.preprocess(trim, z.string()), b: z.string().refine(async () => true).optional() })
    expect(new SchemaConverter().convert(object)).toEqual({ type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } }, required: ['a'] })
  })

  test('a z.lazy property is resolved through the getter', () => {
    const converter = new SchemaConverter()
    expect(converter.convert(z.object({ a: z.lazy(() => z.string()), b: z.lazy(() => z.string().optional()) }))).toEqual({
      type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } }, required: ['a']
    })
  })

  test('isSchema and helpers', () => {
    expect(SchemaConverter.isSchema(z.string())).toBe(true)
    expect(SchemaConverter.isSchema(z4.string())).toBe(true)
    expect(SchemaConverter.isSchema(kfg(c.string()))).toBe(true)
    expect(SchemaConverter.isSchema(c.string())).toBe(false)
    expect(SchemaConverter.isSchema({ type: 'string' })).toBe(false)
    expect(SchemaConverter.isSchema('x')).toBe(false)
    expect(SchemaConverter.escapeRegex('a.b*c/')).toBe('a\\.b\\*c/')
    expect(SchemaConverter.enumSchema([1, 'a'])).toEqual({ type: ['number', 'string'], enum: [1, 'a'] })
  })
})

describe('SchemaConverter: defaults and user callbacks', () => {
  test('jsonDefault normalizes values without a JSON form', () => {
    class Point { x = 1 }
    const cycle: Record<string, unknown> = {}
    cycle.self = cycle
    const shared = { a: 1 }
    expect(SchemaConverter.jsonDefault(1n)).toEqual({ value: 1 })
    expect(SchemaConverter.jsonDefault(2n ** 64n)).toEqual({ value: '18446744073709551616' })
    expect(SchemaConverter.jsonDefault(new Date(0))).toEqual({ value: '1970-01-01T00:00:00.000Z' })
    expect(SchemaConverter.jsonDefault(new Date(Number.NaN))).toBeUndefined()
    expect(SchemaConverter.jsonDefault(new Set([1, 2n]))).toEqual({ value: [1, 2] })
    expect(SchemaConverter.jsonDefault(new Map([['k', new Date(0)]]))).toEqual({ value: [['k', '1970-01-01T00:00:00.000Z']] })
    expect(SchemaConverter.jsonDefault({ a: [1, 'x', true, null], b: Object.create(null) as object })).toEqual({ value: { a: [1, 'x', true, null], b: {} } })
    // The same object in two places is not a cycle.
    expect(SchemaConverter.jsonDefault([shared, shared])).toEqual({ value: [{ a: 1 }, { a: 1 }] })
    for (const value of [() => 1, Symbol('s'), undefined, Number.NaN, Infinity, new Point(), cycle, { f: () => 1 }]) {
      expect(SchemaConverter.jsonDefault(value)).toBeUndefined()
    }
  })

  test('bigint, Date and unserializable defaults', () => {
    const converter = new SchemaConverter()
    expect(converter.convert(z.bigint().default(1n))).toEqual({ type: 'integer', format: 'int64', default: 1 })
    expect(converter.convert(z.date().default(new Date(0)))).toEqual({ type: 'string', format: 'date-time', default: '1970-01-01T00:00:00.000Z' })
    expect(converter.convert(z.any().default(() => () => 1))).toEqual({})
    expect(converter.convert(kfg(c.object({ a: c.string() }, { default: { a: 'x' } })))).toMatchObject({ default: { a: 'x' } })
    expect(converter.warnings).toEqual([
      'A default value has no JSON representation (function, symbol, class instance, NaN or cycle); `default` was omitted'
    ])
    expect(() => JSON.stringify(converter.convert(z.object({ n: z.bigint().default(2n ** 70n) })))).not.toThrow()
  })

  test('throwing defaults, lazy getters and convertSchema hooks are guarded', () => {
    const converter = new SchemaConverter({
      custom: (schema) => {
        if (schema === 'boom') throw new Error('hook failed')
        if (schema === 'raw') throw 'raw failure'
        return undefined
      }
    })
    expect(converter.convert(z.string().default(() => { throw new Error('no default') }))).toEqual({ type: 'string' })
    expect(converter.convert(z.lazy(() => { throw new Error('no lazy') }))).toEqual({})
    expect(converter.convert('boom')).toEqual({})
    expect(converter.convert('raw')).toEqual({})
    expect(converter.convert(z.number())).toEqual({ type: 'number' })
    expect(converter.warnings).toEqual([
      'A default value threw; `default` was omitted: no default',
      'A z.lazy getter threw; the schema is documented as `{}`: no lazy',
      'convertSchema threw; the schema is documented as `{}`: hook failed',
      'convertSchema threw; the schema is documented as `{}`: raw failure'
    ])
  })
})
