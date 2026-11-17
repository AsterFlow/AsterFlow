import type { JsonSchema, SchemaConvertHook } from '../types/openapi'

export interface SchemaConverterOptions {
  /** Tentado antes dos conversores embutidos; `undefined` cai no embutido. */
  custom?: SchemaConvertHook
  /** Destino dos schemas recursivos (`z.lazy`), normalmente `components.schemas`. */
  components?: Record<string, JsonSchema>
}

/** Check de `ZodString`/`ZodNumber` (`_def.checks`). */
interface ZodCheck {
  kind: string
  value?: unknown
  regex?: RegExp
  version?: string
  inclusive?: boolean
}

/**
 * Visão estrutural (duck typing) do `_def` de um schema zod v3: nenhuma
 * importação de `zod`. Cada campo só é lido no `case` do `typeName` que o tem.
 */
interface ZodDef {
  typeName: string
  description?: string
  checks: ZodCheck[]
  value: unknown
  values: readonly unknown[] & Record<string, string | number>
  options: Iterable<unknown>
  left: unknown
  right: unknown
  keyType: ZodLike
  valueType: unknown
  innerType: unknown
  type: unknown
  schema: unknown
  in: unknown
  items: readonly unknown[]
  rest: unknown
  shape(): Record<string, unknown>
  catchall: ZodLike
  unknownKeys: string
  defaultValue(): unknown
  getter(): unknown
  minLength: { value: number } | null
  maxLength: { value: number } | null
  exactLength: { value: number } | null
  minSize: { value: number } | null
  maxSize: { value: number } | null
}

interface ZodLike {
  _def: ZodDef
}

/** Visão estrutural de um shape do `@caeljs/tsh`. */
interface TshLike {
  _type: string
  _optional?: boolean
  _nullable?: boolean
  _default?: unknown
  _min?: number
  _max?: number
  _email?: boolean
  _url?: boolean
  _uuid?: boolean
  _isoDate?: boolean
  _ipAddress?: boolean
  _startsWith?: string
  _endsWith?: string
  _contains?: string
  _int?: boolean
  _multipleOf?: number
  _minLength?: number
  _maxLength?: number
  _exactLength?: number
  _nonEmpty?: boolean
  _partial?: boolean
  _values: readonly unknown[]
  _shape: unknown
  _valueShape: unknown
  shapes: readonly unknown[]
}

interface LazyState {
  name: string
  active: boolean
  recursive: boolean
}

const STRING_FORMATS: Record<string, string> = {
  email: 'email',
  url: 'uri',
  uuid: 'uuid',
  datetime: 'date-time',
  date: 'date',
  time: 'time',
  duration: 'duration'
}

/**
 * Converte schemas de validação (zod v3 e, em melhor esforço, `@caeljs/tsh`) em
 * JSON Schema 2020-12, o dialeto do OpenAPI 3.1. Segue as convenções do
 * `zod-to-json-schema`: union → `anyOf`, discriminatedUnion → `oneOf`,
 * intersection → `allOf`, effects/pipe → schema de entrada.
 */
export class SchemaConverter {
  readonly components: Record<string, JsonSchema>
  readonly #custom?: SchemaConvertHook
  readonly #warnings = new Set<string>()
  readonly #lazy = new Map<object, LazyState>()

  constructor({ custom, components = {} }: SchemaConverterOptions = {}) {
    this.#custom = custom
    this.components = components
  }

  /** Avisos acumulados (cada mensagem uma vez). */
  get warnings(): string[] {
    return [...this.#warnings]
  }

  /** `true` para valores que parecem schemas de validação (zod v3/v4, tsh), não JSON Schema cru. */
  static isSchemaLike(value: unknown): boolean {
    if (typeof value !== 'object' || value === null) return false
    return '_def' in value || '_zod' in value || ('parse' in value && typeof value.parse === 'function')
  }

  /**
   * Corpo/campo obrigatório quando o schema rejeita `undefined` (zod e tsh).
   * `safeParse` roda código do usuário (preprocess, transform, refine async)
   * que pode lançar: nesse caso cai na análise estrutural.
   */
  isRequired(schema: unknown): boolean {
    if (typeof schema !== 'object' || schema === null || !('safeParse' in schema) || typeof schema.safeParse !== 'function') return true
    try {
      return !(schema.safeParse(undefined) as { success: boolean }).success
    } catch {
      const optional = SchemaConverter.#structurallyOptional(schema)
      if (optional === undefined) this.#warnings.add('Could not determine whether a schema is optional (it threw on `undefined`); assumed required')
      return optional !== true
    }
  }

  /** `true`/`false` pela forma do schema; `undefined` quando não dá para saber. */
  static #structurallyOptional(schema: object): boolean | undefined {
    if (SchemaConverter.#isZod(schema)) {
      const def = schema._def
      if (def.typeName === 'ZodOptional' || def.typeName === 'ZodDefault' || def.typeName === 'ZodCatch') return true
      if (def.typeName === 'ZodEffects') return SchemaConverter.#structurallyOptional(def.schema as object)
      if (def.typeName === 'ZodPipeline') return SchemaConverter.#structurallyOptional(def.in as object)
      return undefined
    }
    if (SchemaConverter.#isTsh(schema)) return schema._optional === true || schema._default !== undefined
    return undefined
  }

  convert(schema: unknown): JsonSchema {
    const custom = this.#guard(() => this.#custom?.(schema), 'convertSchema threw; the schema is documented as `{}`')
    if (!custom) return {}
    // Cópia: o hook pode devolver um objeto cacheado/compartilhado e o builder o altera (multipart).
    if (custom.value) return structuredClone(custom.value)
    if (SchemaConverter.#isZod(schema)) return this.#zod(schema)
    if (SchemaConverter.#isTsh(schema)) return this.#tsh(schema)
    if (typeof schema === 'object' && schema !== null && '_zod' in schema) {
      return this.#unsupported('zod v4 schemas are not supported natively; pass `convertSchema` (e.g. z.toJSONSchema)')
    }
    return this.#unsupported('Unknown schema type')
  }

  static #isZod(value: unknown): value is ZodLike {
    return typeof value === 'object' && value !== null && '_def' in value
      && typeof (value._def as { typeName?: unknown } | undefined)?.typeName === 'string'
  }

  static #isTsh(value: unknown): value is TshLike {
    return typeof value === 'object' && value !== null && '_type' in value && typeof value._type === 'string'
      && 'parse' in value && typeof value.parse === 'function'
  }

  /**
   * Roda código do usuário (hook, `defaultValue()`, getter do `z.lazy`) sem
   * deixar uma exceção derrubar o build: devolve `undefined` e registra o aviso.
   */
  #guard<T>(callback: () => T, warning: string): { value: T } | undefined {
    try {
      return { value: callback() }
    } catch (error) {
      this.#warnings.add(`${warning}: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }

  /**
   * Converte um valor `default` em JSON: `bigint` vira número (se seguro) ou
   * string, `Date` vira ISO 8601, `Map`/`Set` viram arrays; objetos simples e
   * arrays são convertidos recursivamente. `undefined` quando não há
   * representação (função, símbolo, `undefined`, NaN/Infinity, instância de
   * classe, ciclo): o `default` deve ser omitido.
   */
  static jsonDefault(value: unknown, seen: Set<object> = new Set()): { value: unknown } | undefined {
    switch (typeof value) {
    case 'string':
    case 'boolean': return { value }
    case 'number': return Number.isFinite(value) ? { value } : undefined
    case 'bigint': return { value: Number.isSafeInteger(Number(value)) ? Number(value) : String(value) }
    case 'object': return SchemaConverter.#jsonObject(value, seen)
    default: return undefined
    }
  }

  static #jsonObject(value: object | null, seen: Set<object>): { value: unknown } | undefined {
    if (value === null) return { value: null }
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : { value: value.toISOString() }
    if (seen.has(value)) return undefined
    const prototype: unknown = Object.getPrototypeOf(value)
    const list = value instanceof Map || value instanceof Set || Array.isArray(value)
    if (!list && prototype !== Object.prototype && prototype !== null) return undefined

    seen.add(value)
    const entries: [string, unknown][] = list ? [...(value as Iterable<unknown>)].map((item, index) => [String(index), item]) : Object.entries(value)
    const result: Record<string, unknown> = {}
    for (const [key, item] of entries) {
      const converted = SchemaConverter.jsonDefault(item, seen)
      if (!converted) return undefined
      result[key] = converted.value
    }
    seen.delete(value)
    return { value: list ? Object.values(result) : result }
  }

  /** `schema` com o `default` em JSON, ou sem ele (com aviso) quando não há representação. */
  #withDefault(schema: JsonSchema, read: () => unknown): JsonSchema {
    const raw = this.#guard(read, 'A default value threw; `default` was omitted')
    if (!raw) return schema
    const value = SchemaConverter.jsonDefault(raw.value)
    if (value) return { ...schema, default: value.value }
    this.#warnings.add('A default value has no JSON representation (function, symbol, class instance, NaN or cycle); `default` was omitted')
    return schema
  }

  #unsupported(message: string): JsonSchema {
    this.#warnings.add(message)
    return {}
  }

  #zod(schema: ZodLike): JsonSchema {
    const result = this.#zodBase(schema)
    return schema._def.description ? { ...result, description: schema._def.description } : result
  }

  #zodBase(schema: ZodLike): JsonSchema {
    const def = schema._def
    switch (def.typeName) {
    case 'ZodString': return this.#zodString(def.checks)
    case 'ZodNumber': return SchemaConverter.#zodNumber(def.checks)
    case 'ZodBigInt': return { type: 'integer', format: 'int64' }
    case 'ZodBoolean': return { type: 'boolean' }
    case 'ZodDate': return { type: 'string', format: 'date-time' }
    case 'ZodNull': return { type: 'null' }
    case 'ZodUndefined':
    case 'ZodNever': return { not: {} }
    case 'ZodAny':
    case 'ZodUnknown':
    case 'ZodVoid': return {}
    case 'ZodLiteral': return this.#literal(def.value)
    case 'ZodEnum': return this.#enum(def.values)
    case 'ZodNativeEnum': return this.#enum(SchemaConverter.#nativeEnumValues(def.values))
    case 'ZodObject': return this.#zodObject(schema)
    case 'ZodArray': return this.#zodArray(def)
    case 'ZodTuple': return this.#zodTuple(def)
    case 'ZodUnion': return { anyOf: [...def.options].map((option) => this.convert(option)) }
    case 'ZodDiscriminatedUnion': return { oneOf: [...def.options].map((option) => this.convert(option)) }
    case 'ZodIntersection': return { allOf: [this.convert(def.left), this.convert(def.right)] }
    case 'ZodRecord': return this.#zodRecord(def)
    case 'ZodMap': return {
      type: 'array',
      items: { type: 'array', prefixItems: [this.convert(def.keyType), this.convert(def.valueType)], minItems: 2, maxItems: 2 }
    }
    case 'ZodSet': return this.#zodSet(def)
    case 'ZodOptional':
    case 'ZodCatch':
    case 'ZodReadonly': return this.convert(def.innerType)
    case 'ZodBranded':
    case 'ZodPromise': return this.convert(def.type)
    case 'ZodNullable': return SchemaConverter.nullable(this.convert(def.innerType))
    case 'ZodDefault': return this.#withDefault(this.convert(def.innerType), () => def.defaultValue())
    case 'ZodEffects': return this.convert(def.schema)
    case 'ZodPipeline': return this.convert(def.in)
    case 'ZodLazy': return this.#lazySchema(schema)
    default: return this.#unsupported(`Unsupported zod type: ${def.typeName}`)
    }
  }

  #zodString(checks: ZodCheck[]): JsonSchema {
    const result: JsonSchema = { type: 'string' }
    const patterns: string[] = []
    for (const check of checks) {
      const format = STRING_FORMATS[check.kind]
      if (format) result.format = format
      else if (check.kind === 'min') result.minLength = check.value as number
      else if (check.kind === 'max') result.maxLength = check.value as number
      else if (check.kind === 'length') Object.assign(result, { minLength: check.value, maxLength: check.value })
      else if (check.kind === 'ip') Object.assign(result, check.version ? { format: `ip${check.version}` } : { anyOf: [{ format: 'ipv4' }, { format: 'ipv6' }] })
      else if (check.kind === 'base64') result.contentEncoding = 'base64'
      else if (check.kind === 'regex') patterns.push(this.#regexSource(check.regex as RegExp))
      else if (check.kind === 'startsWith') patterns.push(`^${SchemaConverter.escapeRegex(String(check.value))}`)
      else if (check.kind === 'endsWith') patterns.push(`${SchemaConverter.escapeRegex(String(check.value))}$`)
      else if (check.kind === 'includes') patterns.push(SchemaConverter.escapeRegex(String(check.value)))
    }
    return SchemaConverter.#withPatterns(result, patterns)
  }

  /** `pattern` não carrega flags: `i`, `m`, `s` e `y` mudam o significado e geram aviso. */
  #regexSource(regex: RegExp): string {
    const flags = regex.flags.replace(/[gud]/g, '')
    if (flags) this.#warnings.add(`Regex flags "${flags}" are not representable in a JSON Schema pattern; /${regex.source}/ is documented without them`)
    return regex.source
  }

  static #withPatterns(result: JsonSchema, patterns: string[]): JsonSchema {
    if (patterns.length === 1) result.pattern = patterns[0]
    if (patterns.length > 1) result.allOf = patterns.map((pattern) => ({ pattern }))
    return result
  }

  static #zodNumber(checks: ZodCheck[]): JsonSchema {
    const result: JsonSchema = { type: 'number' }
    for (const check of checks) {
      const value = check.value as number
      if (check.kind === 'int') result.type = 'integer'
      else if (check.kind === 'min') result[check.inclusive ? 'minimum' : 'exclusiveMinimum'] = value
      else if (check.kind === 'max') result[check.inclusive ? 'maximum' : 'exclusiveMaximum'] = value
      else if (check.kind === 'multipleOf') result.multipleOf = value
    }
    return result
  }

  #literal(value: unknown): JsonSchema {
    if (value === null) return { type: 'null' }
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return { type: typeof value, const: value }
    return this.#unsupported(`Unsupported literal type: ${typeof value}`)
  }

  /**
   * Enum de strings e/ou números: `type` único ou `['string', 'number']`.
   * Enum vazio não aceita nada: `{ not: {} }` (`enum: []` é inválido).
   */
  static enumSchema(values: readonly unknown[]): JsonSchema {
    if (values.length === 0) return { not: {} }
    const types = [...new Set(values.map((value) => typeof value))]
    return { type: types.length === 1 ? types[0] : types, enum: [...values] }
  }

  #enum(values: readonly unknown[]): JsonSchema {
    if (values.length === 0) this.#warnings.add('Empty enum documented as `{ not: {} }` (accepts no value)')
    return SchemaConverter.enumSchema(values)
  }

  /** Remove as chaves reversas que o TypeScript gera para enums numéricos. */
  static #nativeEnumValues(values: Record<string, string | number>): (string | number)[] {
    return Object.keys(values)
      .filter((key) => typeof values[values[key] as string] !== 'number')
      .map((key) => values[key] as string | number)
  }

  #zodObject(schema: ZodLike): JsonSchema {
    const shape = schema._def.shape()
    const result: JsonSchema = { type: 'object', properties: {} }
    const required: string[] = []
    for (const [key, value] of Object.entries(shape)) {
      (result.properties as Record<string, JsonSchema>)[key] = this.convert(value)
      if (this.isRequired(value)) required.push(key)
    }
    if (required.length > 0) result.required = required
    if (schema._def.catchall?._def.typeName !== 'ZodNever') result.additionalProperties = this.convert(schema._def.catchall)
    else if (schema._def.unknownKeys === 'strict') result.additionalProperties = false
    return result
  }

  #zodArray(def: ZodDef): JsonSchema {
    const result: JsonSchema = { type: 'array', items: this.convert(def.type) }
    if (def.minLength) result.minItems = def.minLength.value
    if (def.maxLength) result.maxItems = def.maxLength.value
    if (def.exactLength) Object.assign(result, { minItems: def.exactLength.value, maxItems: def.exactLength.value })
    return result
  }

  #zodTuple(def: ZodDef): JsonSchema {
    const prefixItems = def.items.map((item) => this.convert(item))
    if (def.rest) return { type: 'array', prefixItems, items: this.convert(def.rest), minItems: prefixItems.length }
    return { type: 'array', prefixItems, items: false, minItems: prefixItems.length, maxItems: prefixItems.length }
  }

  #zodRecord(def: ZodDef): JsonSchema {
    const result: JsonSchema = { type: 'object', additionalProperties: this.convert(def.valueType) }
    const key: ZodLike = def.keyType
    // `z.record(z.string(), X)` sem checks não restringe as chaves.
    if (key._def.typeName !== 'ZodString' || key._def.checks.length > 0) result.propertyNames = this.convert(key)
    return result
  }

  #zodSet(def: ZodDef): JsonSchema {
    const result: JsonSchema = { type: 'array', uniqueItems: true, items: this.convert(def.valueType) }
    if (def.minSize) result.minItems = def.minSize.value
    if (def.maxSize) result.maxItems = def.maxSize.value
    return result
  }

  /**
   * `z.lazy` recursivo vira um componente (`#/components/schemas/LazyN`) e as
   * reentradas viram `$ref`, sem estourar a pilha. Lazy não recursivo é inline.
   */
  #lazySchema(schema: ZodLike): JsonSchema {
    let state = this.#lazy.get(schema)
    if (state?.active || state?.recursive) {
      state.recursive = true
      return { $ref: `#/components/schemas/${state.name}` }
    }
    if (!state) this.#lazy.set(schema, state = { name: `Lazy${this.#lazy.size + 1}`, active: false, recursive: false })

    state.active = true
    const inner = this.#guard(() => schema._def.getter(), 'A z.lazy getter threw; the schema is documented as `{}`')
    const result = inner ? this.convert(inner.value) : {}
    state.active = false
    if (!state.recursive) return result

    this.components[state.name] = result
    return { $ref: `#/components/schemas/${state.name}` }
  }

  /** `type: [t, 'null']` para tipos simples, `anyOf` para o resto. */
  static nullable(schema: JsonSchema): JsonSchema {
    if (typeof schema.type === 'string' && schema.enum === undefined && schema.const === undefined) {
      return { ...schema, type: [schema.type, 'null'] }
    }
    return { anyOf: [schema, { type: 'null' }] }
  }

  /**
   * Escapa um texto literal para uso em `pattern`. Só os SyntaxCharacters do
   * ECMA-262: `\-` e `\/` fora de classe são inválidos no modo Unicode (`u`),
   * usado por validadores como o Ajv.
   */
  static escapeRegex(value: string): string {
    return value.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
  }

  #tsh(shape: TshLike): JsonSchema {
    let result = this.#tshBase(shape)
    if (shape._default !== undefined) result = this.#withDefault(result, () => shape._default)
    return shape._nullable ? SchemaConverter.nullable(result) : result
  }

  #tshBase(shape: TshLike): JsonSchema {
    switch (shape._type) {
    case 'string': return SchemaConverter.#tshString(shape)
    case 'number': return SchemaConverter.#tshNumber(shape)
    case 'boolean': return { type: 'boolean' }
    case 'enum': return this.#enum(shape._values)
    case 'array': return this.#tshArray(shape)
    case 'object': return this.#tshObject(shape)
    case 'record': return { type: 'object', additionalProperties: this.convert(shape._valueShape) }
    case 'union': return { anyOf: shape.shapes.map((item) => this.convert(item)) }
    case 'any': return {}
    default: return this.#unsupported(`Unsupported tsh type: ${shape._type}`)
    }
  }

  static #tshString(shape: TshLike): JsonSchema {
    const result: JsonSchema = { type: 'string' }
    if (shape._min !== undefined) result.minLength = shape._min
    if (shape._max !== undefined) result.maxLength = shape._max
    if (shape._email) result.format = 'email'
    if (shape._url) result.format = 'uri'
    if (shape._uuid) result.format = 'uuid'
    if (shape._isoDate) result.format = 'date-time'
    if (shape._ipAddress) result.anyOf = [{ format: 'ipv4' }, { format: 'ipv6' }]
    const patterns: string[] = []
    if (shape._startsWith) patterns.push(`^${SchemaConverter.escapeRegex(shape._startsWith)}`)
    if (shape._endsWith) patterns.push(`${SchemaConverter.escapeRegex(shape._endsWith)}$`)
    if (shape._contains) patterns.push(SchemaConverter.escapeRegex(shape._contains))
    return SchemaConverter.#withPatterns(result, patterns)
  }

  static #tshNumber(shape: TshLike): JsonSchema {
    const result: JsonSchema = { type: shape._int ? 'integer' : 'number' }
    if (shape._min !== undefined) result.minimum = shape._min
    if (shape._max !== undefined) result.maximum = shape._max
    if (shape._multipleOf !== undefined) result.multipleOf = shape._multipleOf
    return result
  }

  #tshArray(shape: TshLike): JsonSchema {
    const result: JsonSchema = { type: 'array', items: this.convert(shape._shape) }
    if (shape._minLength !== undefined) result.minItems = shape._minLength
    if (shape._nonEmpty) result.minItems = Math.max(result.minItems ?? 0, 1)
    if (shape._maxLength !== undefined) result.maxItems = shape._maxLength
    if (shape._exactLength !== undefined) Object.assign(result, { minItems: shape._exactLength, maxItems: shape._exactLength })
    return result
  }

  #tshObject(shape: TshLike): JsonSchema {
    const properties: Record<string, JsonSchema> = {}
    const required: string[] = []
    for (const [key, value] of Object.entries(shape._shape as Record<string, TshLike>)) {
      properties[key] = this.convert(value)
      if (!shape._partial && !value._optional && value._default === undefined) required.push(key)
    }
    return required.length > 0 ? { type: 'object', properties, required } : { type: 'object', properties }
  }
}
