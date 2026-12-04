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
  RequestBodyObject,
  ResolvedOpenApiOptions,
  ResponseObject,
  SecurityRequirementObject,
  SecuritySchemeObject
} from '../types/openapi'
import type { BuildState, GuardOptionsLike, MultipartFieldLike, Origin, RouteParts } from '../types/openapiBuilder'
import { RoutePath } from './RoutePath'
import { SchemaConverter } from './SchemaConverter'

/**
 * Builds the OpenAPI 3.1 document from `app.routes.list()`: paths, operations,
 * parameters, body, responses, security and tags. Each `build()` is
 * independent (new components, ids and warnings).
 */
export class OpenApiBuilder {
  static readonly OPENAPI_VERSION = '3.1.1'
  static readonly VERBS: readonly HttpVerb[] = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch']
  /** Headers the spec says to ignore as `in: header` parameters. */
  static readonly RESERVED_HEADERS = new Set(['accept', 'content-type', 'authorization'])
  static readonly RESPONSE_KEY = /^([1-5]\d\d|[1-5]XX|default)$/
  /** Shape of `HttpErrorBody` from `@asterflow/response`. */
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

  /** Body of the core 422: `details.issues` with the schema errors. */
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

  /** Scheme registered automatically for `.jwt()` (and `.auth()` without a declared scheme). */
  static readonly BEARER_SCHEME = 'bearerAuth'
  static readonly BEARER: SecuritySchemeObject = { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }
  /** Default header of `@asterflow/csrf`. */
  static readonly CSRF_HEADER = 'X-CSRF-Token'
  static readonly MUTATING: ReadonlySet<HttpVerb> = new Set(['post', 'put', 'patch', 'delete'])

  /**
   * @param globalCsrfHeader - Token header when `@asterflow/csrf` is
   * installed in the app (protects every unsafe method without an explicit `.csrf()`).
   */
  constructor(readonly options: ResolvedOpenApiOptions, readonly logger: OpenApiLogger, readonly globalCsrfHeader?: string) {}

  /**
   * @param reserved - Paths served by the plugin (`jsonPath`, `docsPath`): GET and
   * HEAD of real routes there are never reached and are left out of the document.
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
      usesErrorBody: false,
      inferredSchemes: new Set()
    }

    if (this.options.security) this.#checkSecurity(this.options.security, 'global')
    for (const entry of routes) {
      const meta = entry.definition.extensions.openapi ?? {}
      if (meta.hide || this.#isExcluded(entry.path)) continue
      this.#addRoute(state, entry, meta)
    }

    for (const warning of state.converter.warnings) this.logger.warn('OpenAPI schema conversion', { Reason: warning })
    if (state.usesErrorBody) schemas.ErrorBody = structuredClone(OpenApiBuilder.ERROR_BODY)

    const { info, servers, externalDocs, security } = this.options
    const securitySchemes = { ...this.options.securitySchemes }
    for (const name of state.inferredSchemes) securitySchemes[name] ??= structuredClone(OpenApiBuilder.BEARER)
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

  /** `all` becomes the 7 verbs, without overriding explicitly declared verbs. */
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
        // The id of the replaced operation is released: the winner keeps `getA`, not `getA2`.
        const replaced = item[verb]?.operationId
        if (replaced !== undefined) state.operationIds.delete(replaced)
        item[verb] = this.#operation(state, parts, verb, origin, key, parameters, index)
      }
    })
  }

  /** Body, responses, security and parameters from `meta`: computed once per route. */
  #parts(state: BuildState, entry: OpenApiRouteSource, meta: OpenApiRouteMeta, query: ParameterObject[]): RouteParts {
    const schema = entry.definition.schema
    const hasValidation = schema !== undefined || entry.definition.query !== undefined || entry.definition.params !== undefined
    return {
      meta,
      name: meta.summary ?? entry.definition.name,
      parameters: this.#parameters(state, entry, meta, query),
      requestBody: this.#requestBody(state, entry, meta, schema),
      responses: this.#responses(state, meta, hasValidation),
      security: this.#security(state, entry, meta),
      csrfHeader: this.#csrfHeader(entry)
    }
  }

  /**
   * `/u/{id}` and `/u/{name}` are the same path for OpenAPI: the second becomes the
   * first, with the parameters renamed by position.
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
    const { meta, name, requestBody, responses, security, csrfHeader } = parts
    // CSRF header inferred before those of `meta`, which complete/override it.
    const csrf: ParameterObject[] = csrfHeader && OpenApiBuilder.MUTATING.has(verb)
      ? [{ name: csrfHeader, in: 'header', required: true, description: 'CSRF token', schema: { type: 'string' } }]
      : []
    // Path parameters first; those of `meta.parameters` with the same (name, in) complete them.
    const parameters = OpenApiBuilder.#merge([...pathParameters, ...csrf, ...parts.parameters])
    // `all` must not put a body on GET/HEAD: the Fetch API rejects sending it.
    const body = requestBody && !(origin === 'all' && (verb === 'get' || verb === 'head')) ? requestBody : undefined

    return {
      operationId: this.#operationId(state, meta.operationId, verb, key, variant),
      ...name && { summary: name },
      ...meta.description && { description: meta.description },
      ...meta.tags && { tags: [...meta.tags] },
      ...meta.deprecated && { deprecated: true },
      ...meta.externalDocs && { externalDocs: structuredClone(meta.externalDocs) },
      ...parameters.length > 0 && { parameters },
      // Parts computed once per route, copied per operation: no
      // operation shares objects with another (isolated editing, YAML without anchors).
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

  /** Template query, `.params()`/`.query()`, cookies from `.cookies()`, `meta.query`/`meta.headers` and `meta.parameters` (copied), in order. */
  #parameters(state: BuildState, entry: OpenApiRouteSource, meta: OpenApiRouteMeta, query: ParameterObject[]): ParameterObject[] {
    const cookies = entry.definition.extensions.cookies as { schema?: unknown } | undefined
    return [
      ...query,
      ...entry.definition.params === undefined ? [] : this.#objectParameters(state, entry.definition.params, 'path'),
      ...entry.definition.query === undefined ? [] : this.#objectParameters(state, entry.definition.query, 'query'),
      ...cookies?.schema === undefined ? [] : this.#objectParameters(state, cookies.schema, 'cookie'),
      ...meta.query ? this.#objectParameters(state, meta.query, 'query') : [],
      ...meta.headers ? this.#objectParameters(state, meta.headers, 'header') : [],
      ...structuredClone(meta.parameters ?? [])
    ]
  }

  /** Unique by (name, in): the last one completes the first, keeping the position. */
  static #merge(parameters: ParameterObject[]): ParameterObject[] {
    const merged = new Map<string, ParameterObject>()
    for (const parameter of parameters) {
      const id = `${parameter.in}:${parameter.name}`
      merged.set(id, { ...merged.get(id), ...parameter })
    }
    // A raw parameter without `schema`/`content` is invalid in the spec: assume string.
    return [...merged.values()].map((parameter) => parameter.schema || parameter.content ? parameter : { ...parameter, schema: { type: 'string' } })
  }

  #objectParameters(state: BuildState, schema: unknown, location: 'path' | 'query' | 'header' | 'cookie'): ParameterObject[] {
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
      parameters.push({ name, in: location, required: location === 'path' ? true : (json.required?.includes(name) ?? false), schema: property })
    }
    return parameters
  }

  #requestBody(state: BuildState, entry: OpenApiRouteSource, meta: OpenApiRouteMeta, schema: unknown): RequestBodyObject | undefined {
    const multipart = entry.definition.extensions.multipart as Record<string, MultipartFieldLike> | undefined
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
    const meta: OpenApiResponseMeta = SchemaConverter.isSchema(value) ? { schema: value } : (value ?? {}) as OpenApiResponseMeta
    const response: ResponseObject = { description: meta.description ?? OpenApiBuilder.describeStatus(key) }
    // The user raw JSON is copied: the document does not point to their objects.
    if (meta.headers) response.headers = structuredClone(meta.headers)
    if (meta.schema) {
      const schema = SchemaConverter.isSchema(meta.schema) ? state.converter.convert(meta.schema) : structuredClone(meta.schema as JsonSchema)
      response.content = { [meta.contentType ?? 'application/json']: { schema } }
    }
    return response
  }

  /** Default description: status phrase (RFC 9110 §15, e.g. `Not Found`) or a generic one by class. */
  static describeStatus(key: string): string {
    const phrase = STATUS_CODES[key]
    if (phrase) return phrase
    if (key.startsWith('2')) return 'Successful response'
    return key === 'default' ? 'Default response' : `Response ${key}`
  }

  /** Route (`[]` makes it public) → middlewares (`middlewareSecurity`) + extensions (`autoSecurity`) → inherits the global one. */
  #security(state: BuildState, entry: OpenApiRouteSource, meta: OpenApiRouteMeta): SecurityRequirementObject[] | undefined {
    if (meta.security !== undefined) {
      this.#checkSecurity(meta.security, entry.path)
      return meta.security.map((requirement) => ({ ...requirement }))
    }
    const declared = entry.definition.middlewares.flatMap((middleware) => this.options.middlewareSecurity[middleware.name] ?? [])
    if (declared.length > 0) this.#checkSecurity(declared, entry.path)
    const inferred = this.options.autoSecurity ? this.#inferSecurity(state, entry) : []
    const security = [...declared, ...inferred].map((requirement) => ({ ...requirement }))
    return security.length === 0 ? undefined : security
  }

  /**
   * `.jwt()` → `bearerAuth`; `.auth({ strategies })` → one requirement per
   * strategy declared in `securitySchemes` (otherwise `bearerAuth`). `optional`
   * adds `{}` (anonymous access allowed).
   */
  #inferSecurity(state: BuildState, entry: OpenApiRouteSource): SecurityRequirementObject[] {
    const { jwt, auth } = entry.definition.extensions as { jwt?: GuardOptionsLike | false, auth?: GuardOptionsLike | false }
    const requirements: SecurityRequirementObject[] = []
    let optional = false
    for (const [guard, kind] of [[jwt, 'jwt'], [auth, 'auth']] as const) {
      if (!guard) continue
      const scopes = [...guard.scopes ?? []]
      const names = kind === 'auth'
        ? (guard.strategies ?? []).filter((strategy) => strategy in this.options.securitySchemes)
        : []
      if (names.length === 0) {
        names.push(OpenApiBuilder.BEARER_SCHEME)
        if (!(OpenApiBuilder.BEARER_SCHEME in this.options.securitySchemes)) state.inferredSchemes.add(OpenApiBuilder.BEARER_SCHEME)
      }
      for (const name of names) {
        if (!requirements.some((requirement) => name in requirement)) requirements.push({ [name]: scopes })
      }
      optional ||= guard.optional === true
    }
    if (optional) requirements.push({})
    return requirements
  }

  /**
   * Token header when the route uses `.csrf()` or `@asterflow/csrf` is
   * installed on the app (`.csrf(false)` turns it off).
   */
  #csrfHeader(entry: OpenApiRouteSource): string | undefined {
    if (!this.options.autoSecurity) return undefined
    const csrf = entry.definition.extensions.csrf as { header?: string } | false | undefined
    if (csrf === false) return undefined
    if (csrf === undefined) return this.globalCsrfHeader
    return csrf.header ?? this.globalCsrfHeader ?? OpenApiBuilder.CSRF_HEADER
  }

  #checkSecurity(security: SecurityRequirementObject[], where: string): void {
    for (const name of security.flatMap((requirement) => Object.keys(requirement))) {
      if (!(name in this.options.securitySchemes)) {
        this.logger.warn('OpenAPI security requirement references an undeclared scheme', { Scheme: name, Route: where })
      }
    }
  }
}
