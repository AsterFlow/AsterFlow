import { describe, expect, test } from 'bun:test'
import { t } from '@caeljs/tsh'
import { z } from 'zod'
import { z as z4 } from 'zod/v4'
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
    // Checks sem equivalente em JSON Schema são ignorados.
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
      expect(new RegExp(convert(Object.assign(t.string(), { _contains: literal })).pattern as string, 'u').test(literal)).toBe(true)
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
    expect(converter.convert(Object.assign(t.enum(['a']), { _values: [] }))).toEqual({ not: {} })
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

describe('SchemaConverter: tsh', () => {
  test('strings', () => {
    expect(convert(t.string().min(1).max(5).email())).toEqual({ type: 'string', minLength: 1, maxLength: 5, format: 'email' })
    expect(convert(t.string().url())).toEqual({ type: 'string', format: 'uri' })
    expect(convert(t.string().uuid())).toEqual({ type: 'string', format: 'uuid' })
    expect(convert(Object.assign(t.string(), { _isoDate: true }))).toEqual({ type: 'string', format: 'date-time' })
    expect(convert(Object.assign(t.string(), { _ipAddress: true }))).toEqual({ type: 'string', anyOf: [{ format: 'ipv4' }, { format: 'ipv6' }] })
    expect(convert(Object.assign(t.string(), { _startsWith: 'a.', _endsWith: '$', _contains: 'x' }))).toEqual({
      type: 'string', allOf: [{ pattern: '^a\\.' }, { pattern: '\\$$' }, { pattern: 'x' }]
    })
  })

  test('numbers, booleans and enums', () => {
    expect(convert(t.number().int().min(1).max(9))).toEqual({ type: 'integer', minimum: 1, maximum: 9 })
    expect(convert(Object.assign(t.number(), { _multipleOf: 3 }))).toEqual({ type: 'number', multipleOf: 3 })
    expect(convert(t.boolean())).toEqual({ type: 'boolean' })
    expect(convert(t.enum(['a', 'b']))).toEqual({ type: 'string', enum: ['a', 'b'] })
    expect(convert(t.any())).toEqual({})
  })

  test('arrays', () => {
    expect(convert(t.array(t.string()).min(1).max(3))).toEqual({ type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3 })
    expect(convert(Object.assign(t.array(t.string()), { _nonEmpty: true }))).toEqual({ type: 'array', items: { type: 'string' }, minItems: 1 })
    expect(convert(Object.assign(t.array(t.string()), { _exactLength: 2 }))).toEqual({ type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 2 })
  })

  test('objects, records, unions and wrappers', () => {
    expect(convert(t.object({ a: t.string(), b: t.number().optional(), c: t.string().default('x') }))).toEqual({
      type: 'object',
      properties: { a: { type: 'string' }, b: { type: 'number' }, c: { type: 'string', default: 'x' } },
      required: ['a']
    })
    expect(convert(t.object({ a: t.string() }).partial())).toEqual({ type: 'object', properties: { a: { type: 'string' } } })
    expect(convert(t.record(t.string(), t.number()))).toEqual({ type: 'object', additionalProperties: { type: 'number' } })
    expect(convert(t.union([t.string(), t.number()]))).toEqual({ anyOf: [{ type: 'string' }, { type: 'number' }] })
    expect(convert(t.string().nullable())).toEqual({ type: ['string', 'null'] })
    expect(convert(t.enum(['a']).nullable())).toEqual({ anyOf: [{ type: 'string', enum: ['a'] }, { type: 'null' }] })
    expect(convert(t.object({}).nullable())).toEqual({ type: ['object', 'null'], properties: {} })
  })
})

describe('SchemaConverter: misc', () => {
  test('unsupported inputs return {} with warnings', () => {
    const converter = new SchemaConverter()
    expect(converter.convert(z.function())).toEqual({})
    expect(converter.convert(z.symbol())).toEqual({})
    expect(converter.convert(z.literal(Symbol.for('x')))).toEqual({})
    expect(converter.convert(z4.string())).toEqual({})
    expect(converter.convert({})).toEqual({})
    expect(converter.convert(null)).toEqual({})
    expect(converter.convert(Object.assign(t.string(), { _type: 'custom' }))).toEqual({})
    expect(converter.convert({})).toEqual({})
    expect(converter.warnings).toEqual([
      'Unsupported zod type: ZodFunction',
      'Unsupported zod type: ZodSymbol',
      'Unsupported literal type: symbol',
      'zod v4 schemas are not supported natively; pass `convertSchema` (e.g. z.toJSONSchema)',
      'Unknown schema type',
      'Unsupported tsh type: custom'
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
    expect(converter.isRequired(t.string())).toBe(true)
    expect(converter.isRequired(t.string().optional())).toBe(false)
    expect(converter.isRequired(t.string().default('x'))).toBe(false)
    expect(converter.isRequired({})).toBe(true)
    expect(converter.isRequired(null)).toBe(true)
    expect(converter.warnings).toEqual([])
  })

  test('isRequired survives schemas that throw on undefined', async () => {
    const converter = new SchemaConverter()
    const trim = (value: unknown) => (value as string).trim()
    const asyncRefine = z.string().refine(async () => true)
    // Lança sincronamente em `safeParse(undefined)`: cai na análise estrutural.
    expect(() => z.preprocess(trim, z.string()).safeParse(undefined)).toThrow()
    expect(() => asyncRefine.safeParse('x')).toThrow('Async')

    expect(converter.isRequired(z.preprocess(trim, z.string()))).toBe(true)
    expect(converter.isRequired(z.preprocess(trim, z.string()).optional())).toBe(false)
    expect(converter.isRequired(z.preprocess(trim, z.string().optional()))).toBe(false)
    expect(converter.isRequired(z.string().transform(async (value) => value).optional())).toBe(false)
    expect(converter.isRequired(z.string().optional().transform(async (value) => value))).toBe(false)
    expect(converter.isRequired(z.string().default('x').pipe(z.string().refine(async () => true)))).toBe(false)
    expect(converter.isRequired(z.string().catch('x').refine(async () => true))).toBe(false)
    expect(converter.isRequired(Object.assign(t.string().optional(), { safeParse: () => { throw new Error('x') } }))).toBe(false)
    expect(converter.isRequired(Object.assign(t.string(), { safeParse: () => { throw new Error('x') } }))).toBe(true)
    expect(converter.isRequired({ safeParse: () => { throw new Error('x') } })).toBe(true)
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

  test('isSchemaLike and helpers', () => {
    expect(SchemaConverter.isSchemaLike(z.string())).toBe(true)
    expect(SchemaConverter.isSchemaLike(z4.string())).toBe(true)
    expect(SchemaConverter.isSchemaLike(t.string())).toBe(true)
    expect(SchemaConverter.isSchemaLike({ type: 'string' })).toBe(false)
    expect(SchemaConverter.isSchemaLike('x')).toBe(false)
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
    // O mesmo objeto em dois lugares não é ciclo.
    expect(SchemaConverter.jsonDefault([shared, shared])).toEqual({ value: [{ a: 1 }, { a: 1 }] })
    for (const value of [() => 1, Symbol('s'), undefined, Number.NaN, Infinity, new Point(), cycle, { f: () => 1 }]) {
      expect(SchemaConverter.jsonDefault(value)).toBeUndefined()
    }
  })

  test('bigint, Date and unserializable defaults (zod and tsh)', () => {
    const converter = new SchemaConverter()
    expect(converter.convert(z.bigint().default(1n))).toEqual({ type: 'integer', format: 'int64', default: 1 })
    expect(converter.convert(z.date().default(new Date(0)))).toEqual({ type: 'string', format: 'date-time', default: '1970-01-01T00:00:00.000Z' })
    expect(converter.convert(z.any().default(() => () => 1))).toEqual({})
    expect(converter.convert(Object.assign(t.number(), { _default: 5n }))).toEqual({ type: 'number', default: 5 })
    expect(converter.convert(Object.assign(t.string(), { _default: Symbol('x') }))).toEqual({ type: 'string' })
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
