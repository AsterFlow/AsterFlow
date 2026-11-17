import type { JsonSchema, ParameterObject } from '../types/openapi'

/** Uma chave de `paths` do OpenAPI com os parâmetros `in: path` que ela declara. */
export interface RoutePathVariant {
  key: string
  parameters: ParameterObject[]
}

interface ParsedSegment {
  /** Texto literal (`users`) ou `undefined` quando o segmento é um parâmetro. */
  literal?: string
  parameter?: ParameterObject
  optional: boolean
}

/**
 * Converte um template de rota do AsterFlow (`/users/:id.number`, `[...slug]`,
 * `?page.number=1`) em chaves de `paths` do OpenAPI (`/users/{id}`) e parâmetros.
 *
 * Usa a gramática do `@asterflow/url-parser` (tabela do README): `:x`/`[x]`,
 * tipos `.number|.boolean|.array|.enum[a,b]`, opcionais `~`, catch-all `[...x]`,
 * catch-all opcional `[[...x]]`, curinga `*`, query `?a.number=1&~b` e `#frag`.
 * Segmentos opcionais são expandidos em variantes, pois parâmetros de path no
 * OpenAPI são sempre obrigatórios.
 */
export class RoutePath {
  readonly variants: RoutePathVariant[]
  readonly query: ParameterObject[]
  /** Problemas do template (nomes repetidos, defaults inválidos), cada um uma vez. */
  readonly warnings: string[] = []
  #wildcards = 0

  constructor(readonly template: string) {
    const hashless = template.split('#')[0] as string
    const queryStart = hashless.indexOf('?')
    const pathname = queryStart === -1 ? hashless : hashless.slice(0, queryStart)
    const search = queryStart === -1 ? '' : hashless.slice(queryStart + 1)

    this.variants = this.#expand(pathname.split('/').filter(Boolean).map((segment) => this.#segment(segment)))
    this.query = search.split('&').filter(Boolean).map((item) => this.#queryParameter(item))
  }

  /** `/u/{id}` → `/u/{}`: chaves com o mesmo esqueleto são idênticas para o OpenAPI. */
  static skeleton(key: string): string {
    return key.replace(/\{[^}]*\}/g, '{}')
  }

  /** Tipo do url-parser (`number`, `enum[a,b]`, ...) → JSON Schema. */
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
      this.#wildcards += 1
      const name = this.#wildcards === 1 ? 'wildcard' : `wildcard${this.#wildcards}`
      return { parameter: this.#pathParameter(name, undefined, { 'x-asterflow-wildcard': true }), optional: false }
    }
    if (raw.startsWith('[[...') && raw.endsWith(']]')) {
      return { parameter: this.#catchAll(raw.slice(5, -2)), optional: true }
    }
    if (raw.startsWith('[...') && raw.endsWith(']')) {
      return { parameter: this.#catchAll(raw.slice(4, -1)), optional: false }
    }

    const body = raw.startsWith(':') ? raw.slice(1) : raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : undefined
    if (body === undefined) return { literal: raw, optional: false }

    const optional = body.startsWith('~')
    const [name, type] = RoutePath.#nameAndType(optional ? body.slice(1) : body)
    return { parameter: this.#pathParameter(name, type), optional }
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
    if (eq !== -1) {
      const value = RoutePath.#castDefault(item.slice(eq + 1), schema)
      if (Number.isNaN(value)) this.#warn(`Query default of "${name}" is not a number; omitted`)
      else schema.default = value
    }
    // O url-parser separa arrays por vírgula: `?tags=a,b`.
    if (schema.type === 'array') Object.assign(parameter, { style: 'form', explode: false })
    return parameter
  }

  static #castDefault(value: string, schema: JsonSchema): unknown {
    if (schema.type === 'number') return Number(value)
    if (schema.type === 'boolean') return value === 'true' || value === '1'
    if (schema.type === 'array') return value.split(',')
    return value
  }

  /** Expande cada segmento opcional em "com" e "sem" o parâmetro. */
  #expand(segments: ParsedSegment[]): RoutePathVariant[] {
    let variants: ParsedSegment[][] = [[]]
    for (const segment of segments) {
      const withSegment = variants.map((variant) => [...variant, segment])
      variants = segment.optional ? [...variants, ...withSegment] : withSegment
    }
    // Variante mais curta primeiro, na ordem de declaração.
    return variants
      .sort((a, b) => a.length - b.length)
      .map((variant) => this.#variant(variant))
  }

  /**
   * Cada expressão do template mapeia um único parâmetro (OAS 3.1 §4.8.2):
   * nomes repetidos (`/a/:id/b/:id`) viram `id`, `id2`...
   */
  #variant(segments: ParsedSegment[]): RoutePathVariant {
    const used = new Set<string>()
    const parameters: ParameterObject[] = []
    const parts = segments.map((segment) => {
      if (!segment.parameter) return segment.literal
      let parameter = segment.parameter
      if (used.has(parameter.name)) {
        let suffix = 2
        while (used.has(`${parameter.name}${suffix}`)) suffix += 1
        this.#warn(`Repeated path parameter "${parameter.name}" renamed to "${parameter.name}${suffix}"`)
        parameter = { ...parameter, name: `${parameter.name}${suffix}` }
      }
      used.add(parameter.name)
      parameters.push(parameter)
      return `{${parameter.name}}`
    })
    return { key: `/${parts.join('/')}`, parameters }
  }

  #warn(message: string): void {
    if (!this.warnings.includes(message)) this.warnings.push(message)
  }
}
