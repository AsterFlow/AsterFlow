import type { JsonSchema, ParameterObject } from '../types/openapi'
import type { ParsedSegment, RoutePathVariant } from '../types/routePath'

/**
 * Converts an AsterFlow route template (`/users/:id.number`, `[...slug]`,
 * `?page.number=1`) into OpenAPI `paths` keys (`/users/{id}`) and parameters.
 *
 * Uses the `url-ast` grammar (README table): `:x`/`[x]`,
 * types `.number|.boolean|.array|.enum[a,b]`, optional `~`, catch-all `[...x]`,
 * optional segment `[[x]]`, optional catch-all `[[...x]]`, wildcard `*`, query `?a.number=1&~b` and `#frag`.
 * An optional one is expanded into two keys, since path parameters in OpenAPI are
 * always required; every other segment must be present for the route to match.
 *
 * The router refuses repeated parameter names and invalid defaults, so no template here has them.
 */
export class RoutePath {
  readonly variants: RoutePathVariant[]
  readonly query: ParameterObject[]

  constructor(readonly template: string) {
    const hashless = template.split('#')[0] as string
    const queryStart = hashless.indexOf('?')
    const pathname = queryStart === -1 ? hashless : hashless.slice(0, queryStart)
    const search = queryStart === -1 ? '' : hashless.slice(queryStart + 1)

    this.variants = this.#expand(pathname.split('/').filter(Boolean).map((segment) => this.#segment(segment)))
    this.query = search.split('&').filter(Boolean).map((item) => this.#queryParameter(item))
  }

  /** `/u/{id}` → `/u/{}`: keys with the same skeleton are identical for OpenAPI. */
  static skeleton(key: string): string {
    return key.replace(/\{[^}]*\}/g, '{}')
  }

  /** `url-ast` type (`number`, `enum[a,b]`, ...) → JSON Schema. */
  static typeSchema(type: string | undefined): JsonSchema {
    if (type === 'number') return { type: 'number' }
    if (type === 'boolean') return { type: 'boolean' }
    if (type === 'array') return { type: 'array', items: { type: 'string' } }
    const members = type?.match(/^enum\[(.*)\]$/)?.[1]
    if (members !== undefined) return { type: 'string', enum: members.split(',').filter(Boolean) }
    return { type: 'string' }
  }

  #segment(raw: string): ParsedSegment {
    if (raw === '*') {
      // `*` has no name of its own; a parameter of the template may already be called `wildcard`.
      const name = /[:[]~?wildcard\b/.test(this.template) ? 'wildcard2' : 'wildcard'
      return { parameter: this.#pathParameter(name, undefined, { 'x-asterflow-wildcard': true }), optional: false }
    }
    if (raw.startsWith('[[...') && raw.endsWith(']]')) {
      return { parameter: this.#catchAll(raw.slice(5, -2)), optional: true }
    }
    if (raw.startsWith('[[') && raw.endsWith(']]')) {
      const [name, type] = RoutePath.#nameAndType(raw.slice(2, -2))
      return { parameter: this.#pathParameter(name, type), optional: true }
    }
    if (raw.startsWith('[...') && raw.endsWith(']')) {
      return { parameter: this.#catchAll(raw.slice(4, -1)), optional: false }
    }

    const body = raw.startsWith(':') ? raw.slice(1) : raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : undefined
    if (body === undefined) return { literal: raw, optional: false }

    // `~` makes the parameter optional in the types, but the router only matches a filled segment.
    const [name, type] = RoutePath.#nameAndType(body.startsWith('~') ? body.slice(1) : body)
    return { parameter: this.#pathParameter(name, type), optional: false }
  }

  /** `id.enum[a,b]` → `['id', 'enum[a,b]']`. */
  static #nameAndType(body: string): [string, string | undefined] {
    const dot = body.indexOf('.')
    return dot === -1 ? [body, undefined] : [body.slice(0, dot), body.slice(dot + 1)]
  }

  #catchAll(name: string): ParameterObject {
    return this.#pathParameter(name, undefined, {
      description: 'Catch-all: captures the remaining path segments (may contain `/`).',
      'x-asterflow-catch-all': true
    })
  }

  #pathParameter(name: string, type: string | undefined, extra: Partial<ParameterObject> = {}): ParameterObject {
    return { name, in: 'path', required: true, schema: RoutePath.typeSchema(type), ...extra }
  }

  #queryParameter(item: string): ParameterObject {
    const eq = item.indexOf('=')
    const declaration = eq === -1 ? item : item.slice(0, eq)
    const optional = declaration.startsWith('~')
    const [name, type] = RoutePath.#nameAndType(optional ? declaration.slice(1) : declaration)
    const schema = RoutePath.typeSchema(type)
    const parameter: ParameterObject = { name, in: 'query', required: !optional && eq === -1, schema }
    if (eq !== -1) schema.default = RoutePath.#castDefault(item.slice(eq + 1), schema)
    // `url-ast` splits arrays by comma: `?tags=a,b`.
    if (schema.type === 'array') Object.assign(parameter, { style: 'form', explode: false })
    return parameter
  }

  static #castDefault(value: string, schema: JsonSchema): unknown {
    if (schema.type === 'number') return Number(value)
    if (schema.type === 'boolean') return value === 'true' || value === '1'
    if (schema.type === 'array') return value.split(',')
    return value
  }

  /** Expands each optional segment into "with" and "without" the parameter. */
  #expand(segments: ParsedSegment[]): RoutePathVariant[] {
    let variants: ParsedSegment[][] = [[]]
    for (const segment of segments) {
      const withSegment = variants.map((variant) => [...variant, segment])
      variants = segment.optional ? [...variants, ...withSegment] : withSegment
    }
    // Shortest variant first, in declaration order.
    return variants
      .sort((a, b) => a.length - b.length)
      .map((variant) => ({
        key: `/${variant.map(({ parameter, literal }) => parameter ? `{${parameter.name}}` : literal).join('/')}`,
        parameters: variant.flatMap(({ parameter }) => parameter ?? [])
      }))
  }
}
