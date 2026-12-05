import { Kfg, KfgDriver, KfgValidationError } from 'kfg'
import type { KfgError, KfgIssue, SchemaNode } from './types/kfg'
import { copyPlain } from './copy'

/**
 * `code` by TypeBox error number (`ValueErrorType` of the 0.34 line kfg depends on).
 * Unlisted numbers are plain type mismatches.
 */
const CODES: ReadonlyMap<number, string> = new Map([
  ...[2, 22, 24, 36, 38, 51, 43, 10, 8, 1].map((type) => [type, 'too_big'] as const),
  ...[4, 23, 25, 37, 39, 52, 44, 11, 9, 3].map((type) => [type, 'too_small'] as const),
  ...[26, 40, 12].map((type) => [type, 'not_multiple_of'] as const),
  ...[49, 50, 53].map((type) => [type, 'invalid_string'] as const),
  [5, 'not_unique'],
  [32, 'invalid_literal'],
  [42, 'unrecognized_keys'],
  [62, 'invalid_union']
])

type Result = { value: unknown } | { issues: KfgIssue[] }

const validators = new WeakMap<object, Validator>()

/**
 * Validates `value` with a schema of `c` (never mutated).
 *
 * @returns The Standard Schema result: the parsed value or the issues.
 */
export function validate(schema: object, value: unknown): Result {
  let validator = validators.get(schema)
  if (!validator) {
    validator = new Validator(schema)
    validators.set(schema, validator)
  }
  return validator.run(value)
}

/**
 * Validates with the schemas of `kfg`, through the public API of the `kfg` the
 * application installed: its string formats, defaults and conversions apply as they do
 * in a `Kfg` config. Each schema gets one reusable synchronous `Kfg` instance.
 *
 * kfg only runs the `refines` of object properties. They are therefore taken out of the
 * schema given to it and run here, so the refines of array items and records run too.
 */
class Validator {
  readonly #config: { load(): unknown, toJSON(): unknown, unload(): unknown }
  readonly #schema: SchemaNode
  /** Nodes with a `refines` in them or below them. */
  readonly #refined = new WeakSet<SchemaNode>()
  #input: unknown

  constructor(schema: SchemaNode) {
    const read = (): Record<string, unknown> => ({ value: this.#input })
    class ValueDriver extends KfgDriver<Record<string, never>, false> {
      load(): Record<string, unknown> { return read() }
      save(): void {}
    }
    this.#schema = schema
    this.#config = new Kfg(new ValueDriver({ name: 'asterflow', async: false }), { value: this.#prepare(schema) as never }, { forceExit: false })
  }

  run(value: unknown): Result {
    let data: unknown
    this.#input = copyPlain(value)
    try {
      this.#config.load()
      data = (this.#config.toJSON() as { value?: unknown }).value
    } catch (error) {
      if (error instanceof KfgValidationError) return { issues: this.#issues(error.errors as KfgError[]) }
      throw error
    } finally {
      // The instance outlives the request: do not keep its body in memory.
      this.#input = undefined
      this.#config.unload()
    }
    const issues: KfgIssue[] = []
    this.#refine(this.#schema, data, [], issues)
    return issues.length > 0 ? { issues } : { value: data }
  }

  /** First failure of each path: a missing key is also reported as a type mismatch. */
  #issues(errors: readonly KfgError[]): KfgIssue[] {
    const issues = new Map<string, KfgIssue>()
    for (const error of errors) {
      if (issues.has(error.path)) continue
      issues.set(error.path, {
        path: this.#path(error.path),
        message: error.schema.custom_error ?? error.message,
        code: CODES.get(error.type) ?? 'invalid_type'
      })
    }
    return [...issues.values()]
  }

  /** Converts a JSON pointer below `/value` to a path, with the indexes of arrays as numbers. */
  #path(pointer: string): (string | number)[] {
    let node: SchemaNode | undefined = this.#schema
    return pointer.split('/').slice(2).map((token) => {
      const key = token.replaceAll('~1', '/').replaceAll('~0', '~')
      const items = node?.items
      node = items === undefined
        ? node?.properties?.[key] ?? Object.values(node?.patternProperties ?? {})[0]
        : Array.isArray(items) ? items[Number(key)] : items
      return items === undefined ? key : Number(key)
    })
  }

  /**
   * Copies a schema without its `refines` (kfg also writes defaults into the schema it
   * receives, so the application's own object is never handed to it).
   */
  #prepare(node: SchemaNode): SchemaNode {
    const { refines, ...copy } = node
    let refined = refines !== undefined && refines.length > 0
    const visit = (child: SchemaNode): SchemaNode => {
      const prepared = this.#prepare(child)
      refined ||= this.#refined.has(child)
      return prepared
    }
    const visitAll = (children: Record<string, SchemaNode>): Record<string, SchemaNode> =>
      Object.fromEntries(Object.entries(children).map(([key, child]) => [key, visit(child)]))

    if (copy.properties) copy.properties = visitAll(copy.properties)
    if (copy.patternProperties) copy.patternProperties = visitAll(copy.patternProperties)
    if (copy.items) copy.items = Array.isArray(copy.items) ? copy.items.map(visit) : visit(copy.items)
    if (copy.anyOf) copy.anyOf = copy.anyOf.map(visit)
    if (copy.allOf) copy.allOf = copy.allOf.map(visit)
    if (refined) this.#refined.add(node)
    return copy
  }

  /** Runs the `refines` of `node` and of everything below it. */
  #refine(node: SchemaNode, value: unknown, path: (string | number)[], issues: KfgIssue[]): void {
    if (value === undefined || !this.#refined.has(node)) return
    for (const refine of node.refines ?? []) {
      const result = refine(value)
      if (result !== true) issues.push({ path, message: typeof result === 'string' ? result : node.custom_error ?? 'Invalid value', code: 'custom' })
    }
    for (const child of node.allOf ?? []) this.#refine(child, value, path, issues)
    if (node.anyOf?.some((branch) => this.#refined.has(branch)) && !node.anyOf.some((branch) => 'value' in validate(branch, value))) {
      issues.push({ path, message: node.custom_error ?? 'Expected union value', code: 'invalid_union' })
    }
    if (typeof value !== 'object' || value === null) return
    if (Array.isArray(value)) {
      const { items } = node
      if (items) value.forEach((item, index) => this.#refine((Array.isArray(items) ? items[index] : items) as SchemaNode, item, [...path, index], issues))
      return
    }
    const patterns = Object.entries(node.patternProperties ?? {})
    for (const [key, item] of Object.entries(value)) {
      const child = node.properties?.[key] ?? patterns.find(([pattern]) => new RegExp(pattern).test(key))?.[1]
      if (child) this.#refine(child, item, [...path, key], issues)
    }
  }
}
