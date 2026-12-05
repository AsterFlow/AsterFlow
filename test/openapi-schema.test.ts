import { describe, expect, test } from 'bun:test'
import { c } from 'kfg'
import { z } from 'zod'
import { z as bundled4 } from 'zod/v4'
import { z as z4 } from 'zod4'
import { SchemaConverter } from '../plugins/openapi/src/controllers/SchemaConverter'
import type { JsonSchema } from '../plugins/openapi/src/types/openapi'

const convert = (schema: unknown) => new SchemaConverter().convert(schema)


describe('SchemaConverter: zod through z.toJSONSchema and zod-to-json-schema', () => {
  const user = { type: 'object', properties: { name: { type: 'string', minLength: 1 }, age: { type: 'integer' } }, required: ['name'] }

  test.each([['zod 3', z], ['zod 4', z4], ['zod/v4 of zod 3.25', bundled4]] as const)('%s objects, optional bodies and descriptions', (_name, zod) => {
    const z = zod as typeof z4
    const schema = z.object({ name: z.string().min(1), age: z.number().int().optional() })
    const converted = convert(schema) as JsonSchema & { properties: { age: JsonSchema } }
    expect({ ...converted, properties: { ...converted.properties, age: { type: converted.properties.age.type } } }).toEqual(user)
    expect(convert(schema.optional())).toMatchObject({ type: 'object', required: ['name'] })
    expect(convert(z.string().describe('Name'))).toMatchObject({ type: 'string', description: 'Name' })
    expect(convert(z.string().transform((value) => value.length))).toEqual({ type: 'string' })
  })

  test.each([['zod 3', z], ['zod 4', z4]] as const)('%s recursive schemas become a component', (_name, zod) => {
    const z = zod as typeof z4
    type Node = { children: Node[] }
    const Node: z4.ZodType<Node> = z.lazy(() => z.object({ children: z.array(Node) }))
    const components: Record<string, JsonSchema> = {}
    const converted = new SchemaConverter({ components }).convert(z.object({ root: Node }))
    const refs = JSON.stringify([converted, components]).match(/#\/components\/schemas\/Lazy\d+/g) ?? []
    expect(refs.length).toBeGreaterThan(0)
    for (const ref of refs) expect(components[ref.split('/').at(-1)!]).toBeDefined()
  })

  test('bigint and Date defaults become JSON', () => {
    expect(convert(z.object({ n: z.bigint().default(1n) }))).toMatchObject({ properties: { n: { default: 1 } } })
    expect(convert(z4.object({ n: z4.number().default(2) }))).toMatchObject({ properties: { n: { default: 2 } } })
  })
})

describe('SchemaConverter: c (kfg)', () => {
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
    const nested = (schema: Record<string, unknown>) => convert({ [kind]: 'Any', ...schema })
    expect(nested({ type: 'Date' })).toEqual({ type: 'string', format: 'date-time' })
    expect(nested({ type: 'bigint' })).toEqual({ type: 'integer', format: 'int64' })
    expect(nested({ type: 'array', items: [{ type: 'string' }] })).toEqual({ type: 'array', prefixItems: [{ type: 'string' }], items: false })
    expect(nested({ anyOf: [{ type: 'string' }, { type: 'null' }] })).toEqual({ anyOf: [{ type: 'string' }, { type: 'null' }] })
    expect(nested({ allOf: [{ type: 'string' }], not: { const: 'x' } })).toEqual({ allOf: [{ type: 'string' }], not: { const: 'x' } })
    expect(nested({ type: 'object', additionalProperties: { type: 'string' } })).toEqual({ type: 'object', additionalProperties: { type: 'string' } })
  })

  test('does not change the schema and isRequired follows its default', () => {
    const schema = c.object({ a: c.string({ default: 'x' }) })
    const before = JSON.stringify(schema)
    convert(schema)
    expect(JSON.stringify(schema)).toBe(before)
    const converter = new SchemaConverter()
    expect(converter.isRequired(c.string())).toBe(true)
    expect(converter.isRequired(c.string({ default: 'x' }))).toBe(false)
  })
})

describe('SchemaConverter: misc', () => {
  test('unsupported inputs return {} with warnings', () => {
    const converter = new SchemaConverter()
    expect(converter.convert(z.function())).toEqual({})
    expect(converter.convert({})).toEqual({})
    expect(converter.convert(null)).toEqual({})
    expect(converter.convert({})).toEqual({})
    expect(converter.warnings).toEqual(['Unknown schema type; pass `convertSchema` to document it'])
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
    expect(new SchemaConverter().convert(object)).toEqual({ type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } } })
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
    expect(SchemaConverter.isSchema(c.string())).toBe(true)
    expect(SchemaConverter.isSchema({ type: 'string' })).toBe(false)
    expect(SchemaConverter.isSchema('x')).toBe(false)
    expect(SchemaConverter.escapeRegex('a.b*c/')).toBe('a\\.b\\*c/')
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
    expect(converter.convert(c.object({ a: c.string() }, { default: { a: 'x' } }))).toMatchObject({ default: { a: 'x' } })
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
    expect(converter.convert(z.string().default(() => { throw new Error('no default') }))).toEqual({})
    expect(converter.convert(z.lazy(() => { throw new Error('no lazy') }))).toEqual({})
    expect(converter.convert('boom')).toEqual({})
    expect(converter.convert('raw')).toEqual({})
    expect(converter.convert(z.number())).toEqual({ type: 'number' })
    expect(converter.warnings).toEqual([
      'The zod schema could not be converted; it is documented as `{}`: no default',
      'The zod schema could not be converted; it is documented as `{}`: no lazy',
      'convertSchema threw; the schema is documented as `{}`: hook failed',
      'convertSchema threw; the schema is documented as `{}`: raw failure'
    ])
  })
})
