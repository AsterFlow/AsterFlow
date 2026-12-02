// Converts TS checker types into JSON Schema 2020-12 (no dependency besides `typescript`).
import { relative, sep } from 'path'
import ts from 'typescript'
import type { JsonSchema, SchemaDefinitions, SchemaWarning } from '../types/typegen'

/** Names (symbol or alias) from lib/node_modules emitted as `string` + `format: binary`. */
const BINARY_NAMES = new Set([
  'Uint8Array', 'Uint8ClampedArray', 'ArrayBuffer', 'SharedArrayBuffer', 'DataView', 'Buffer',
  'Blob', 'File', 'ReadableStream', 'AsyncIterable', 'FileBody', 'StreamBody'
])

/** Lib objects that `JSON.stringify` turns into `{}`. */
const OPAQUE_NAMES = new Set(['Map', 'Set', 'WeakMap', 'WeakSet', 'RegExp', 'Error', 'Promise'])

/** Primitives that carry a brand through an intersection (`string & { __brand }`). */
const PRIMITIVE = ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.BigIntLike

/** No body (204, `noContent()`). */
const NO_CONTENT: JsonSchema = { not: {} }

/** Prefix of the provisional `$defs` ids (replaced by the final name in `finalize()`). */
const PENDING = '\u0000def:'

/** A `$defs` entry without a final name yet: base name + declaration file (stable tie-break key). */
interface PendingDef {
  base: string
  file: string
  text: string
  schema: JsonSchema
}

/**
 * Converts `TypeChecker` types into JSON Schema. Named types declared
 * inside the project root (interfaces, classes, aliases, enums) go to
 * `$defs` and are referenced through `$ref`; lib/node_modules types are
 * expanded structurally (recursive external aliases also become `$defs`).
 */
export class SchemaWriter {
  readonly #checker: ts.TypeChecker
  readonly #root: string
  /** Type -> provisional id in `#pending`. */
  readonly #named = new Map<ts.Type, string>()
  readonly #pending = new Map<string, PendingDef>()
  /** Types being converted (cuts recursion in unions, arrays, tuples and objects). */
  readonly #stack = new Set<ts.Type>()
  /** Recursive external aliases that got a `$defs` entry in `#guarded`. */
  readonly #recursive = new Set<ts.Type>()
  /** Path (readable JSON pointer) of the value being converted, for the warnings. */
  #path: string[] = []
  #warn?: SchemaWarning

  constructor(checker: ts.TypeChecker, root: string) {
    this.#checker = checker
    this.#root = root
  }

  /** Schema of `type`; `warn` receives the warnings prefixed by `label` + path (`200 body.raw is any`). */
  write(type: ts.Type, warn: SchemaWarning, label = 'body'): JsonSchema {
    this.#warn = warn
    this.#path = [label]
    if (this.#isNoContent(type)) return NO_CONTENT
    return this.#convert(type) ?? {}
  }

  /** Binary schema (`file()`/`stream()`). */
  static binary(): JsonSchema {
    return { type: 'string', format: 'binary' }
  }

  /**
   * Closes the `$defs`: stable final names (name collision -> the 1st per
   * file keeps the name, the others get the module as a prefix,
   * `src_legacy_Owner`) and `rename` rewrites the provisional `$ref`s.
   */
  finalize(): SchemaDefinitions {
    const names = new Map<string, string>()
    const groups = new Map<string, [string, PendingDef][]>()
    for (const entry of this.#pending) groups.set(entry[1].base, [...(groups.get(entry[1].base) ?? []), entry])
    for (const [base, members] of groups) {
      members.sort(([, a], [, b]) => a.file.localeCompare(b.file) || a.text.localeCompare(b.text))
      members.forEach(([id, def], index) => {
        let name = index === 0 ? base : `${def.file.replace(/\.[cm]?[jt]sx?$/, '').replace(/[^A-Za-z0-9_]/g, '_')}_${base}`
        for (let n = 2; [...names.values()].includes(name); n++) name = `${base}_${n}`
        names.set(id, name)
      })
    }
    const rename = (schema: JsonSchema): JsonSchema => JSON.parse(JSON.stringify(schema), (key, value: unknown) =>
      key === '$ref' && typeof value === 'string' ? `#/$defs/${names.get(value.slice('#/$defs/'.length))}` : value) as JsonSchema
    const entries = [...this.#pending].map(([id, def]): [string, JsonSchema] => [names.get(id)!, rename(def.schema)])
    const defs = Object.fromEntries(entries.sort(([a], [b]) => a.localeCompare(b)))
    return { defs, rename }
  }

  #isNoContent(type: ts.Type): boolean {
    return (type.flags & (ts.TypeFlags.Never | ts.TypeFlags.Undefined | ts.TypeFlags.Void)) !== 0
  }

  #emit(message: string): void {
    this.#warn?.(`${this.#path.join('')}${message}`)
  }

  /** Converts `type` as the child `segment` (`.field`, `[]`, `[0]`) of the current path. */
  #child(type: ts.Type, segment: string): JsonSchema | undefined {
    this.#path.push(segment)
    try {
      return this.#convert(type)
    } finally {
      this.#path.pop()
    }
  }

  /** `undefined` = drop (function, symbol). */
  #convert(type: ts.Type): JsonSchema | undefined {
    const flags = type.flags
    if (flags & ts.TypeFlags.Any) {
      this.#emit(' is any')
      return {}
    }
    if (flags & ts.TypeFlags.Unknown) {
      this.#emit(' is unknown')
      return {}
    }
    if (flags & ts.TypeFlags.Never) return NO_CONTENT
    if (this.#isBinary(type)) return SchemaWriter.binary()
    if (flags & (ts.TypeFlags.BigInt | ts.TypeFlags.BigIntLiteral)) {
      this.#emit(': bigint is not JSON-serializable (emitted as string)')
      return { type: 'string' }
    }
    if (flags & (ts.TypeFlags.ESSymbolLike | ts.TypeFlags.Undefined | ts.TypeFlags.Void)) return undefined
    if (flags & ts.TypeFlags.Null) return { type: 'null' }
    // Brand (`string & { __brand }`) -> the primitive, without `$defs`.
    const primitive = type.isIntersection() ? type.types.find((member) => member.flags & PRIMITIVE) : undefined
    if (primitive) return this.#convert(primitive)

    const name = this.#defName(type)
    if (name) return this.#ref(type, name)
    return this.#structural(type)
  }

  #structural(type: ts.Type): JsonSchema | undefined {
    const flags = type.flags
    if (flags & ts.TypeFlags.StringLiteral) return { type: 'string', const: (type as ts.StringLiteralType).value }
    if (flags & ts.TypeFlags.NumberLiteral) return { type: 'number', const: (type as ts.NumberLiteralType).value }
    if (flags & ts.TypeFlags.BooleanLiteral) return { type: 'boolean', const: this.#booleanValue(type) }
    if (flags & (ts.TypeFlags.String | ts.TypeFlags.TemplateLiteral | ts.TypeFlags.StringMapping)) return { type: 'string' }
    if (flags & ts.TypeFlags.Number) return { type: 'number' }
    if (flags & ts.TypeFlags.Boolean) return { type: 'boolean' }
    return this.#guarded(type, () => type.isUnion() ? this.#union(type.types) : this.#object(type))
  }

  /**
   * Cuts the recursion of composite types: a recursive external alias
   * (`type Json = string | Json[] | ...`) becomes a `$defs` entry with a `$ref` to itself;
   * a recursive anonymous type becomes `{}` + a warning.
   */
  #guarded(type: ts.Type, build: () => JsonSchema | undefined): JsonSchema | undefined {
    const alias = type.aliasSymbol
    if (this.#stack.has(type)) {
      if (alias) {
        if (!this.#recursive.has(type)) {
          this.#recursive.add(type)
          this.#allocate(type, alias, this.#safeName(alias.getName()))
        }
        return { $ref: `#/$defs/${this.#named.get(type)}` }
      }
      this.#emit(`: recursive anonymous type ${this.#checker.typeToString(type)} (emitted as {})`)
      return {}
    }

    this.#stack.add(type)
    let schema: JsonSchema | undefined
    try {
      schema = build()
    } finally {
      this.#stack.delete(type)
    }
    if (!this.#recursive.has(type)) return schema
    const id = this.#named.get(type)!
    this.#pending.get(id)!.schema = schema ?? {}
    return { $ref: `#/$defs/${id}` }
  }

  #booleanValue(type: ts.Type): boolean {
    return (type as ts.Type & { intrinsicName?: string }).intrinsicName === 'true'
  }

  /** Union: `undefined` disappears, literals become `enum`, `true|false` becomes `boolean`. */
  #union(members: readonly ts.Type[]): JsonSchema | undefined {
    const kept = members.filter((member) => !(member.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.ESSymbolLike)))
    const literals = kept.filter((member) => member.flags & (ts.TypeFlags.StringLiteral | ts.TypeFlags.NumberLiteral | ts.TypeFlags.BooleanLiteral))
    const others = kept.filter((member) => !literals.includes(member))
    const values = literals.map((member) => member.isLiteral() ? member.value as string | number : this.#booleanValue(member))
    const schemas: JsonSchema[] = []

    const bools = values.filter((value) => typeof value === 'boolean')
    const rest: (string | number | boolean)[] = values.filter((value) => typeof value !== 'boolean')
    if (bools.length === 2) schemas.push({ type: 'boolean' })
    else if (bools.length === 1) rest.push(bools[0]!)
    if (rest.length === 1) schemas.push(this.#literal(rest[0]!))
    else if (rest.length > 1) schemas.push(this.#enum(rest, literals))

    for (const member of others) {
      const schema = this.#convert(member)
      if (schema) schemas.push(schema)
    }
    if (schemas.length === 0) return undefined
    return schemas.length === 1 ? schemas[0] : { anyOf: schemas }
  }

  #literal(value: string | number | boolean): JsonSchema {
    return { type: typeof value as 'string' | 'number' | 'boolean', const: value }
  }

  /** `enum` with `type` when homogeneous (`integer` for integer numeric enums). */
  #enum(values: (string | number | boolean)[], literals: ts.Type[]): JsonSchema {
    const kinds = new Set(values.map((value) => typeof value))
    if (kinds.size !== 1) return { enum: values }
    const [kind] = kinds
    const isEnum = literals.some((member) => member.flags & ts.TypeFlags.EnumLiteral)
    if (kind === 'number') return { type: isEnum && values.every((value) => Number.isInteger(value)) ? 'integer' : 'number', enum: values }
    return { type: kind as 'string' | 'boolean', enum: values }
  }

  #object(type: ts.Type): JsonSchema | undefined {
    const checker = this.#checker
    const symbol = type.getSymbol()
    const symbolName = symbol?.getName()
    const external = this.#isExternal(symbol)
    if (symbolName === 'Date' && external) return { type: 'string', format: 'date-time' }

    const toJSON = type.getProperty('toJSON')
    if (toJSON) {
      const signature = checker.getTypeOfSymbol(toJSON).getCallSignatures()[0]
      if (signature) return this.#convert(checker.getReturnTypeOfSignature(signature))
    }
    if (checker.isTupleType(type)) return this.#tuple(type as ts.TupleTypeReference)
    if (checker.isArrayType(type)) {
      const [item] = checker.getTypeArguments(type as ts.TypeReference)
      return { type: 'array', items: item ? this.#child(item, '[]') ?? {} : {} }
    }
    if (symbolName && external && OPAQUE_NAMES.has(symbolName)) {
      this.#emit(`: ${symbolName} is not JSON-serializable (serializes as {})`)
      return { type: 'object' }
    }

    const properties = checker.getPropertiesOfType(type)
    if (properties.length === 0 && type.getCallSignatures().length > 0) return undefined
    if (symbol && symbol.flags & ts.SymbolFlags.Class && external && symbol.getDeclarations()?.length) {
      this.#emit(`: external class ${symbolName} has no toJSON (emitted structurally)`)
    }
    const schema: JsonSchema & { properties: Record<string, JsonSchema> } = { type: 'object', properties: {} }
    const required: string[] = []
    for (const property of properties) {
      const key = property.getName()
      if (key.startsWith('__@') || key.startsWith('#') || property.flags & ts.SymbolFlags.Method) continue
      const propertyType = checker.getTypeOfSymbol(property)
      const members = propertyType.isUnion() ? propertyType.types : [propertyType]
      const optional = (property.flags & ts.SymbolFlags.Optional) !== 0 || members.some((member) => member.flags & ts.TypeFlags.Undefined)
      this.#path.push(`.${key}`)
      let converted: JsonSchema | undefined
      try {
        converted = propertyType.isUnion() && optional ? this.#union(members) : this.#convert(propertyType)
      } finally {
        this.#path.pop()
      }
      if (!converted || this.#isFunction(propertyType)) continue
      schema.properties[key] = converted
      if (!optional) required.push(key)
    }
    const index = checker.getIndexInfosOfType(type)[0]
    if (index) schema.additionalProperties = this.#child(index.type, '[*]') ?? {}
    if (required.length > 0) schema.required = required
    return schema
  }

  /** Tuple: positional items in `prefixItems`; a `...rest` becomes `items`, otherwise `items: false`. */
  #tuple(type: ts.TupleTypeReference): JsonSchema {
    const elements = this.#checker.getTypeArguments(type)
    const { elementFlags, minLength } = type.target
    const rest = elementFlags.findIndex((flag) => flag & (ts.ElementFlags.Rest | ts.ElementFlags.Variadic))
    const fixed = rest === -1 ? elements : elements.slice(0, rest)
    const prefixItems = fixed.map((element, index) => this.#child(element, `[${index}]`) ?? {})
    const items = rest === -1 ? false : this.#child(elements[rest]!, '[]') ?? {}
    return { type: 'array', prefixItems, items, minItems: minLength }
  }

  #isFunction(type: ts.Type): boolean {
    return type.getCallSignatures().length > 0 && type.getProperties().length === 0
  }

  /** Binary only for lib/node_modules types (a project `File` interface is an object). */
  #isBinary(type: ts.Type): boolean {
    const symbol = type.aliasSymbol ?? type.getSymbol()
    const name = symbol?.getName()
    return name !== undefined && BINARY_NAMES.has(name) && this.#isExternal(symbol)
  }

  /** `true` when the symbol comes from lib/node_modules/outside the root. */
  #isExternal(symbol: ts.Symbol | undefined): boolean {
    const declarations = symbol?.getDeclarations() ?? []
    if (declarations.length === 0) return true
    return declarations.every((declaration) => {
      const rel = relative(this.#root, declaration.getSourceFile().fileName)
      return rel.startsWith('..') || rel.split(sep).includes('node_modules') || rel.split('/').includes('node_modules')
    })
  }

  #relativeFile(symbol: ts.Symbol): string {
    const file = symbol.getDeclarations()?.[0]?.getSourceFile().fileName
    return file ? relative(this.#root, file).split(sep).join('/') : ''
  }

  #safeName(name: string): string {
    return name.replace(/[^A-Za-z0-9_]/g, '_')
  }

  /** Base name in `$defs` (project alias/interface/class/enum), with generic arguments. */
  #defName(type: ts.Type): string | undefined {
    if (this.#named.has(type)) return this.#named.get(type)
    const alias = type.aliasSymbol
    let symbol: ts.Symbol | undefined
    let args: readonly ts.Type[] = []
    if (alias && !this.#isExternal(alias)) {
      symbol = alias
      args = type.aliasTypeArguments ?? []
    } else {
      const own = type.getSymbol()
      const named = ts.SymbolFlags.Interface | ts.SymbolFlags.Class | ts.SymbolFlags.Enum
      if (!own || !(own.flags & named) || this.#isExternal(own)) return undefined
      symbol = own
      if (type.flags & ts.TypeFlags.Object && (type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) {
        args = this.#checker.getTypeArguments(type as ts.TypeReference)
      }
    }
    return this.#safeName([symbol.getName(), ...args.map((arg) => this.#argName(arg))].join('_'))
  }

  #argName(type: ts.Type): string {
    const own = type.aliasSymbol?.getName() ?? type.getSymbol()?.getName()
    if (own && !own.startsWith('__')) return own
    return this.#checker.typeToString(type)
  }

  /** Reserves a provisional id for `type` (the final name comes out in `finalize()`). */
  #allocate(type: ts.Type, symbol: ts.Symbol, base: string): string {
    const id = `${PENDING}${this.#pending.size}`
    this.#named.set(type, id)
    this.#pending.set(id, { base, file: this.#relativeFile(symbol), text: this.#checker.typeToString(type), schema: {} })
    return id
  }

  #ref(type: ts.Type, base: string): JsonSchema {
    if (this.#named.has(type)) return { $ref: `#/$defs/${this.#named.get(type)}` }
    const id = this.#allocate(type, (type.aliasSymbol && !this.#isExternal(type.aliasSymbol) ? type.aliasSymbol : type.getSymbol())!, base)
    this.#pending.get(id)!.schema = this.#structural(type) ?? {}
    return { $ref: `#/$defs/${id}` }
  }
}
