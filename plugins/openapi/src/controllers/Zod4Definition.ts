import type { Zod4Def, Zod4Like, ZodCheck, ZodDef } from '../types/schemaConverter'

/** zod 4 check → name and fields of the equivalent zod 3 check. */
const CHECKS: Record<string, (def: Zod4Def) => Partial<ZodCheck> & { kind: string }> = {
  min_length: (def) => ({ kind: 'min', value: def.minimum }),
  max_length: (def) => ({ kind: 'max', value: def.maximum }),
  length_equals: (def) => ({ kind: 'length', value: def.length }),
  min_size: (def) => ({ kind: 'min', value: def.minimum }),
  max_size: (def) => ({ kind: 'max', value: def.maximum }),
  size_equals: (def) => ({ kind: 'length', value: def.size }),
  greater_than: (def) => ({ kind: 'min', value: def.value, inclusive: def.inclusive }),
  less_than: (def) => ({ kind: 'max', value: def.value, inclusive: def.inclusive }),
  multiple_of: (def) => ({ kind: 'multipleOf', value: def.value }),
  number_format: (def) => ({ kind: def.format?.startsWith('float') ? 'float' : 'int' }),
  string_format: (def) => {
    switch (def.format) {
    case 'regex': return { kind: 'regex', regex: def.pattern }
    case 'starts_with': return { kind: 'startsWith', value: def.prefix }
    case 'ends_with': return { kind: 'endsWith', value: def.suffix }
    case 'includes': return { kind: 'includes', value: def.includes }
    case 'guid': return { kind: 'uuid' }
    case 'ipv4': return { kind: 'ip', version: 'v4' }
    case 'ipv6': return { kind: 'ip', version: 'v6' }
    default: return { kind: def.format ?? 'custom' }
    }
  }
}

/** zod 4 `def.type` → zod 3 `typeName`, for the types whose name is not the capitalized `type`. */
const TYPE_NAMES: Record<string, string> = {
  bigint: 'ZodBigInt',
  enum: 'ZodNativeEnum',
  prefault: 'ZodDefault',
  nonoptional: 'ZodReadonly',
  success: 'ZodBoolean',
  pipe: 'ZodPipeline'
}

/**
 * Reads a zod 4 schema as a zod 3 definition, so `SchemaConverter` has a single set of rules.
 * Structural: `@asterflow/openapi` does not import zod.
 */
export class Zod4Definition {
  static read(schema: Zod4Like): Partial<ZodDef> & { typeName: string } {
    const def = schema._zod.def
    const typeName = TYPE_NAMES[def.type] ?? `Zod${def.type.charAt(0).toUpperCase()}${def.type.slice(1)}`
    const checks = Zod4Definition.#checks(def)
    const limit = (kind: string) => checks.find((check) => check.kind === kind) as { value: number } | undefined ?? null

    switch (def.type) {
    case 'string':
    case 'number': return { typeName, checks }
    case 'literal': return { typeName, values: def.values as ZodDef['values'] }
    case 'enum': return { typeName, values: def.entries as ZodDef['values'] }
    // Without a catchall the unknown keys are dropped; `strictObject` has a `never` catchall and `looseObject` an `unknown` one.
    case 'object': return {
      typeName,
      shape: () => def.shape as Record<string, unknown>,
      unknownKeys: def.catchall?._zod.def.type === 'never' ? 'strict' : 'strip',
      catchall: def.catchall?._zod.def.type === 'never' ? undefined : def.catchall
    }
    case 'array': return { typeName, type: def.element, minLength: limit('min'), maxLength: limit('max'), exactLength: limit('length') }
    case 'set': return { typeName, valueType: def.valueType, minSize: limit('min'), maxSize: limit('max'), exactSize: limit('length') }
    case 'union': return { typeName: def.discriminator === undefined ? typeName : 'ZodDiscriminatedUnion', options: def.options }
    case 'default':
    case 'prefault': return { typeName, innerType: def.innerType, defaultValue: () => def.defaultValue }
    case 'promise': return { typeName, type: def.innerType }
    // `z.preprocess` is a pipe that starts with a transform: what it accepts is described by its output side.
    case 'pipe': return { typeName, in: def.in?._zod.def.type === 'transform' ? def.out : def.in }
    case 'lazy': return { typeName, getter: () => def.getter?.() }
    case 'template_literal': return { typeName: 'ZodString', checks: [{ kind: 'regex', regex: schema._zod.pattern }] }
    case 'file': return { typeName: 'ZodFile' }
    // The other types have the same fields in both versions.
    default: return { ...def as object, typeName }
    }
  }

  /** Checks of a schema, its own (`z.email()`, `z.int()`) first. */
  static #checks(def: Zod4Def): ZodCheck[] {
    return [...def.check === undefined ? [] : [def], ...(def.checks ?? []).map((check) => check._zod.def)]
      .flatMap((check) => CHECKS[check.check ?? '']?.(check) ?? [])
  }
}
