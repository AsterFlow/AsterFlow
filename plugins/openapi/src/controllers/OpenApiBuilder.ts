import { STATUS_CODES } from 'node:http'
import type {
  HttpVerb,
  JsonSchema,
  OpenAPIObject,
  OpenApiLogger,
  OpenApiResponseMeta,
  OpenApiRouteMeta,
  OpenApiRouteSource,
  OperationObject,
  ParameterObject,
  PathItemObject,
  RequestBodyObject,
  ResolvedOpenApiOptions,
  ResponseObject,
  SecurityRequirementObject,
  TagObject
} from '../types/openapi'
import { RoutePath } from './RoutePath'
import { SchemaConverter } from './SchemaConverter'

/** Critério de campo do `@asterflow/multipart` (só o que importa ao documento). */
interface MultipartFieldLike {
  required?: boolean
  multiple?: boolean
}

type Origin = 'explicit' | 'all'

/** Estado de uma única execução de `build()`. */
interface BuildState {
  converter: SchemaConverter
  paths: Record<string, PathItemObject>
  origins: Map<string, Origin>
  skeletons: Map<string, string>
  operationIds: Set<string>
  tags: TagObject[]
  reserved: Set<string>
  usesErrorBody: boolean
}

/** Partes de uma operação que não dependem do verbo nem da variante do path. */
interface RouteParts {
  meta: OpenApiRouteMeta
  name?: string
  parameters: ParameterObject[]
  requestBody?: RequestBodyObject
  responses: Record<string, ResponseObject>
  security?: SecurityRequirementObject[]
}

/**
 * Monta o documento OpenAPI 3.1 a partir de `app.routes()`: paths, operações,
 * parâmetros, corpo, respostas, segurança e tags. Cada `build()` é
 * independente (componentes, ids e avisos novos).
 */
export class OpenApiBuilder {
  static readonly OPENAPI_VERSION = '3.1.1'
  static readonly VERBS: readonly HttpVerb[] = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch']
  /** Cabeçalhos que o spec manda ignorar como parâmetros `in: header`. */
  static readonly RESERVED_HEADERS = new Set(['accept', 'content-type', 'authorization'])
  static readonly RESPONSE_KEY = /^([1-5]\d\d|[1-5]XX|default)$/
  /** Formato de `errorBody()` do `@asterflow/response`. */
  static readonly ERROR_BODY: JsonSchema = {
    type: 'object',
    properties: {
      error: { type: 'string' },
      code: { type: 'string' },
      message: { type: 'string' },
      details: { type: 'object', additionalProperties: true }
    },
    required: ['error', 'code', 'message']
  }

  /** Corpo do 422 do core: `details.issues` com os erros do schema. */
  static readonly VALIDATION_ERROR: JsonSchema = {
    allOf: [
      { $ref: '#/components/schemas/ErrorBody' },
      {
        type: 'object',
        properties: { details: { type: 'object', properties: { issues: {} }, required: ['issues'], additionalProperties: true } },
        required: ['details']
      }
    ]
  }

  constructor(readonly options: ResolvedOpenApiOptions, readonly logger: OpenApiLogger) {}

  /**
   * @param reserved paths atendidos pelo plugin (`jsonPath`, `docsPath`): GET e
   * HEAD de rotas reais neles nunca são alcançados e saem do documento.
   */
  build(routes: readonly OpenApiRouteSource[], reserved: readonly string[] = []): OpenAPIObject {
    const schemas: Record<string, JsonSchema> = {}
    const state: BuildState = {
      converter: new SchemaConverter({ custom: this.options.convertSchema, components: schemas }),
      paths: {},
      origins: new Map(),
      skeletons: new Map(),
      operationIds: new Set(),
      tags: this.options.tags.map((tag) => ({ ...tag })),
      reserved: new Set(reserved),
      usesErrorBody: false
    }

    if (this.options.security) this.#checkSecurity(this.options.security, 'global')
    for (const entry of routes) {
      const meta = entry.route.extensions.openapi ?? {}
      if (meta.hide || this.#isExcluded(entry.path)) continue
      this.#addRoute(state, entry, meta)
    }

    for (const warning of state.converter.warnings) this.logger.warn('OpenAPI schema conversion', { Reason: warning })
    if (state.usesErrorBody) schemas.ErrorBody = structuredClone(OpenApiBuilder.ERROR_BODY)

    const { info, servers, externalDocs, security, securitySchemes } = this.options
    const components = {
      ...Object.keys(schemas).length > 0 && { schemas },
      ...Object.keys(securitySchemes).length > 0 && { securitySchemes }
    }
    return {
      openapi: OpenApiBuilder.OPENAPI_VERSION,
      info,
      ...servers && { servers },
      ...state.tags.length > 0 && { tags: state.tags },
      ...externalDocs && { externalDocs },
      ...security && { security },
      paths: state.paths,
      ...Object.keys(components).length > 0 && { components }
    }
  }

  #isExcluded(path: string): boolean {
    return this.options.exclude.some((pattern) => typeof pattern === 'string' ? pattern === path : pattern.test(path))
  }

  /** `all` vira os 7 verbos, sem sobrescrever verbos declarados explicitamente. */
  static #verbs(methods: readonly string[]): [HttpVerb, Origin][] {
    const verbs = new Map<HttpVerb, Origin>()
    for (const method of methods) {
      if (method === 'all') {
        for (const verb of OpenApiBuilder.VERBS) if (!verbs.has(verb)) verbs.set(verb, 'all')
      } else {
        verbs.set(method as HttpVerb, 'explicit')
      }
    }
    return [...verbs]
  }

  #addRoute(state: BuildState, entry: OpenApiRouteSource, meta: OpenApiRouteMeta): void {
    const routePath = new RoutePath(entry.path)
    for (const warning of routePath.warnings) this.logger.warn('OpenAPI route template', { Route: entry.path, Reason: warning })
    for (const tag of meta.tags ?? []) {
      if (!state.tags.some((known) => known.name === tag)) state.tags.push({ name: tag })
    }

    const verbs = OpenApiBuilder.#verbs(entry.methods)
    const parts = this.#parts(state, entry, meta, routePath.query)
    if (parts.requestBody && verbs.some(([verb, origin]) => origin === 'explicit' && (verb === 'get' || verb === 'head'))) {
      this.logger.warn('Request body documented on GET/HEAD: browsers (Fetch) cannot send it', { Route: entry.path })
    }

    routePath.variants.forEach((variant, index) => {
      const { key, parameters } = this.#claimKey(state, variant.key, variant.parameters, entry.path)
      for (const [verb, origin] of verbs) {
        if ((verb === 'get' || verb === 'head') && state.reserved.has(key)) {
          this.logger.warn('Route shadowed by the OpenAPI endpoint; omitted from the document', { Method: verb.toUpperCase(), Path: key })
          continue
        }
        const slot = `${verb} ${key}`
        const previous = state.origins.get(slot)
        if (previous === 'explicit' && origin === 'all') continue
        if (previous === origin) this.logger.warn('Duplicate OpenAPI operation; the last route wins', { Method: verb.toUpperCase(), Path: key })
        state.origins.set(slot, origin)

        const item = state.paths[key] ??= {}
        // O id da operação substituída é liberado: a vencedora fica com `getA`, não `getA2`.
        const replaced = item[verb]?.operationId
        if (replaced !== undefined) state.operationIds.delete(replaced)
        item[verb] = this.#operation(state, parts, verb, origin, key, parameters, index)
      }
    })
  }

  /** Corpo, respostas, segurança e parâmetros de `meta`: calculados uma vez por rota. */
  #parts(state: BuildState, entry: OpenApiRouteSource, meta: OpenApiRouteMeta, query: ParameterObject[]): RouteParts {
    const schema = entry.route.getSchema()
    return {
      meta,
      name: meta.summary ?? entry.route.name,
      parameters: this.#parameters(state, meta, query),
      requestBody: this.#requestBody(state, entry, meta, schema),
      responses: this.#responses(state, meta, schema !== undefined),
      security: this.#security(entry, meta)
    }
  }

  /**
   * `/u/{id}` e `/u/{name}` são o mesmo path para o OpenAPI: a segunda vira a
   * primeira, com os parâmetros renomeados por posição.
   */
  #claimKey(state: BuildState, key: string, parameters: ParameterObject[], template: string) {
    const skeleton = RoutePath.skeleton(key)
    const existing = state.skeletons.get(skeleton)
    const cloned = parameters.map((parameter) => structuredClone(parameter))
    if (existing === undefined) {
      state.skeletons.set(skeleton, key)
      return { key, parameters: cloned }
    }
    if (existing !== key) {
      this.logger.warn('OpenAPI paths with the same shape were merged', { Path: template, Into: existing })
      const names = [...existing.matchAll(/\{([^}]*)\}/g)].map((match) => match[1] as string)
      cloned.forEach((parameter, index) => { parameter.name = names[index] as string })
    }
    return { key: existing, parameters: cloned }
  }

  #operation(
    state: BuildState,
    parts: RouteParts,
    verb: HttpVerb,
    origin: Origin,
    key: string,
    pathParameters: ParameterObject[],
    variant: number
  ): OperationObject {
    const { meta, name, requestBody, responses, security } = parts
    // Parâmetros de path primeiro; os de `meta.parameters` com o mesmo (name, in) os completam.
    const parameters = OpenApiBuilder.#merge([...pathParameters, ...parts.parameters])
    // `all` não deve pôr corpo em GET/HEAD: a Fetch API rejeita o envio.
    const body = requestBody && !(origin === 'all' && (verb === 'get' || verb === 'head')) ? requestBody : undefined

    return {
      operationId: this.#operationId(state, meta.operationId, verb, key, variant),
      ...name && { summary: name },
      ...meta.description && { description: meta.description },
      ...meta.tags && { tags: [...meta.tags] },
      ...meta.deprecated && { deprecated: true },
      ...meta.externalDocs && { externalDocs: structuredClone(meta.externalDocs) },
      ...parameters.length > 0 && { parameters },
      // Partes calculadas uma vez por rota, copiadas por operação: nenhuma
      // operação compartilha objetos com outra (edição isolada, YAML sem âncoras).
      ...body && { requestBody: structuredClone(body) },
      responses: structuredClone(responses),
      ...security && { security: structuredClone(security) }
    }
  }

  #operationId(state: BuildState, explicit: string | undefined, verb: HttpVerb, key: string, variant: number): string {
    const base = explicit ?? OpenApiBuilder.operationIdFor(verb, key)
    if (explicit !== undefined && variant === 0 && state.operationIds.has(explicit)) {
      this.logger.warn('Duplicate operationId; a numeric suffix was added', { OperationId: explicit })
    }
    let id = base
    for (let suffix = 2; state.operationIds.has(id); suffix += 1) id = `${base}${suffix}`
    state.operationIds.add(id)
    return id
  }

  /** `get` + `/pets/{id}/{x}` → `getPetsByIdAndX`; `/` → `getRoot`. */
  static operationIdFor(verb: HttpVerb, key: string): string {
    const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1)
    let id = verb
    let afterParameter = false
    for (const segment of key.split('/').filter(Boolean)) {
      const parameter = segment.match(/^\{(.*)\}$/)?.[1]
      const words = (parameter ?? segment).split(/[^a-zA-Z0-9]+/).filter(Boolean).map(capitalize).join('')
      if (parameter === undefined) id += words
      else id += `${afterParameter ? 'And' : 'By'}${words}`
      afterParameter = parameter !== undefined
    }
    return id === verb ? `${verb}Root` : id
  }

  /** Query do template, `meta.query`/`meta.headers` e `meta.parameters` (copiados), em ordem. */
  #parameters(state: BuildState, meta: OpenApiRouteMeta, query: ParameterObject[]): ParameterObject[] {
    return [
      ...query,
      ...meta.query ? this.#objectParameters(state, meta.query, 'query') : [],
      ...meta.headers ? this.#objectParameters(state, meta.headers, 'header') : [],
      ...structuredClone(meta.parameters ?? [])
    ]
  }

  /** Únicos por (name, in): o último completa o primeiro, mantendo a posição. */
  static #merge(parameters: ParameterObject[]): ParameterObject[] {
    const merged = new Map<string, ParameterObject>()
    for (const parameter of parameters) {
      const id = `${parameter.in}:${parameter.name}`
      merged.set(id, { ...merged.get(id), ...parameter })
    }
    // Parâmetro cru sem `schema`/`content` é inválido no spec: assume string.
    return [...merged.values()].map((parameter) => parameter.schema || parameter.content ? parameter : { ...parameter, schema: { type: 'string' } })
  }

  #objectParameters(state: BuildState, schema: unknown, location: 'query' | 'header'): ParameterObject[] {
    const json = state.converter.convert(schema)
    if (json.type !== 'object' || !json.properties) {
      this.logger.warn('OpenAPI parameters schema must be an object; ignored', { In: location })
      return []
    }
    const parameters: ParameterObject[] = []
    for (const [name, property] of Object.entries(json.properties)) {
      if (location === 'header' && OpenApiBuilder.RESERVED_HEADERS.has(name.toLowerCase())) {
        this.logger.warn('OpenAPI ignores Accept, Content-Type and Authorization header parameters', { Header: name })
        continue
      }
      parameters.push({ name, in: location, required: json.required?.includes(name) ?? false, schema: property })
    }
    return parameters
  }

  #requestBody(state: BuildState, entry: OpenApiRouteSource, meta: OpenApiRouteMeta, schema: unknown): RequestBodyObject | undefined {
    const multipart = entry.route.extensions.multipart as Record<string, MultipartFieldLike> | undefined
    if (schema === undefined && !multipart) return undefined

    const body: JsonSchema = schema === undefined ? { type: 'object', properties: {} } : state.converter.convert(schema)
    let required = schema === undefined || state.converter.isRequired(schema)
    if (multipart) {
      const fields = Object.entries(multipart)
      body.type = 'object'
      body.properties = { ...body.properties }
      for (const [field, criteria] of fields) {
        const file: JsonSchema = { type: 'string', contentMediaType: 'application/octet-stream' }
        body.properties[field] = criteria.multiple ? { type: 'array', items: file } : file
        if (criteria.required) body.required = [...new Set([...body.required ?? [], field])]
      }
      if (schema === undefined) required = fields.some(([, criteria]) => criteria.required)
    }

    const contentType = meta.requestBody?.contentType ?? (multipart ? 'multipart/form-data' : 'application/json')
    return {
      ...meta.requestBody?.description && { description: meta.requestBody.description },
      required: meta.requestBody?.required ?? required,
      content: { [contentType]: { schema: body } }
    }
  }

  #responses(state: BuildState, meta: OpenApiRouteMeta, hasSchema: boolean): Record<string, ResponseObject> {
    const responses: Record<string, ResponseObject> = {}
    for (const [key, value] of Object.entries(meta.responses ?? {})) {
      if (!OpenApiBuilder.RESPONSE_KEY.test(key)) {
        this.logger.warn('Invalid OpenAPI response key; ignored', { Key: key })
        continue
      }
      responses[key] = this.#response(state, key, value)
    }
    if (Object.keys(responses).length === 0) responses['200'] = { description: 'Successful response' }
    if (hasSchema && this.options.errorResponses && !responses['422']) {
      state.usesErrorBody = true
      responses['422'] = {
        description: 'Validation failed',
        content: { 'application/json': { schema: structuredClone(OpenApiBuilder.VALIDATION_ERROR) } }
      }
    }
    return responses
  }

  #response(state: BuildState, key: string, value: unknown): ResponseObject {
    const meta: OpenApiResponseMeta = SchemaConverter.isSchemaLike(value) ? { schema: value as OpenApiResponseMeta['schema'] } : (value ?? {}) as OpenApiResponseMeta
    const response: ResponseObject = { description: meta.description ?? OpenApiBuilder.describeStatus(key) }
    // JSON cru do usuário é copiado: o documento não aponta para objetos dele.
    if (meta.headers) response.headers = structuredClone(meta.headers)
    if (meta.schema) {
      const schema = SchemaConverter.isSchemaLike(meta.schema) ? state.converter.convert(meta.schema) : structuredClone(meta.schema as JsonSchema)
      response.content = { [meta.contentType ?? 'application/json']: { schema } }
    }
    return response
  }

  /** Descrição padrão: frase do status (RFC 9110 §15, ex.: `Not Found`) ou genérica pela classe. */
  static describeStatus(key: string): string {
    const phrase = STATUS_CODES[key]
    if (phrase) return phrase
    if (key.startsWith('2')) return 'Successful response'
    return key === 'default' ? 'Default response' : `Response ${key}`
  }

  /** Rota (`[]` torna pública) → middlewares (`middlewareSecurity`) → herda a global. */
  #security(entry: OpenApiRouteSource, meta: OpenApiRouteMeta): SecurityRequirementObject[] | undefined {
    const security = meta.security
      ?? entry.route.middlewares.flatMap((middleware) => this.options.middlewareSecurity[middleware.name] ?? [])
    if (meta.security === undefined && security.length === 0) return undefined
    this.#checkSecurity(security, entry.path)
    return security.map((requirement) => ({ ...requirement }))
  }

  #checkSecurity(security: SecurityRequirementObject[], where: string): void {
    for (const name of security.flatMap((requirement) => Object.keys(requirement))) {
      if (!(name in this.options.securitySchemes)) {
        this.logger.warn('OpenAPI security requirement references an undeclared scheme', { Scheme: name, Route: where })
      }
    }
  }
}
