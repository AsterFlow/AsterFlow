/**
 * OpenAPI 3.1 document types (the subset used by the plugin) and the configuration types.
 * Types-only file: nothing here exists at runtime.
 * It also holds the plugin configuration types (`OpenApiConfig`, `OpenApiHeaders`,
 * `ResolvedOpenApiOptions`), since they are public API shared by the whole module.
 */
import type { AsterResponse } from '@asterflow/response'
import type { AnySchema } from '@asterflow/router'

/** JSON Schema 2020-12 (base dialect of OpenAPI 3.1). Open to extra keywords. */
export interface JsonSchema {
  $ref?: string
  type?: string | string[]
  format?: string
  title?: string
  description?: string
  default?: unknown
  const?: unknown
  enum?: unknown[]
  properties?: Record<string, JsonSchema>
  required?: string[]
  additionalProperties?: boolean | JsonSchema
  propertyNames?: JsonSchema
  items?: boolean | JsonSchema
  prefixItems?: JsonSchema[]
  minItems?: number
  maxItems?: number
  uniqueItems?: boolean
  minLength?: number
  maxLength?: number
  pattern?: string
  minimum?: number
  maximum?: number
  exclusiveMinimum?: number
  exclusiveMaximum?: number
  multipleOf?: number
  anyOf?: JsonSchema[]
  oneOf?: JsonSchema[]
  allOf?: JsonSchema[]
  not?: JsonSchema
  contentMediaType?: string
  contentEncoding?: string
  readOnly?: boolean
  [keyword: string]: unknown
}

/** OpenAPI 3.1 `Contact` object: contact responsible for the API. */
export interface ContactObject { name?: string, url?: string, email?: string }
/** OpenAPI 3.1 `License` object: license of the API. */
export interface LicenseObject { name: string, identifier?: string, url?: string }

/** OpenAPI 3.1 `Info` object: API metadata. */
export interface InfoObject {
  title: string
  version: string
  summary?: string
  description?: string
  termsOfService?: string
  contact?: ContactObject
  license?: LicenseObject
}

/** `Server Variable` object: replaceable variable in the server URL. */
export interface ServerVariableObject { enum?: string[], default: string, description?: string }
/** `Server` object: server that hosts the API. */
export interface ServerObject { url: string, description?: string, variables?: Record<string, ServerVariableObject> }
/** `External Documentation` object: link to external documentation. */
export interface ExternalDocumentationObject { url: string, description?: string }
/** `Tag` object: grouping of operations. */
export interface TagObject { name: string, description?: string, externalDocs?: ExternalDocumentationObject }

/** Where a parameter is sent. */
export type ParameterLocation = 'query' | 'header' | 'path' | 'cookie'

/** `Parameter` object: parameter of an operation. */
export interface ParameterObject {
  name: string
  in: ParameterLocation
  description?: string
  required?: boolean
  deprecated?: boolean
  style?: string
  explode?: boolean
  schema?: JsonSchema
  content?: Record<string, MediaTypeObject>
  [extension: `x-${string}`]: unknown
}

/** `Header` object: header of a response. */
export interface HeaderObject {
  description?: string
  required?: boolean
  schema?: JsonSchema
}

/** `Media Type` object: schema and example of a content type. */
export interface MediaTypeObject {
  schema?: JsonSchema
  example?: unknown
}

/** `Request Body` object: body accepted by an operation. */
export interface RequestBodyObject {
  description?: string
  required?: boolean
  content: Record<string, MediaTypeObject>
}

/** `Response` object: response of an operation. */
export interface ResponseObject {
  description: string
  headers?: Record<string, HeaderObject>
  content?: Record<string, MediaTypeObject>
}

/** Security scheme name → scopes. `{}` allows anonymous access. */
export type SecurityRequirementObject = Record<string, string[]>

/** `OAuth Flow` object: configuration of an OAuth2 flow. */
export interface OAuthFlowObject {
  authorizationUrl?: string
  tokenUrl?: string
  refreshUrl?: string
  scopes: Record<string, string>
}

/** `Security Scheme` object: security scheme declared in `components`. */
export type SecuritySchemeObject =
  | { type: 'apiKey', name: string, in: 'query' | 'header' | 'cookie', description?: string }
  | { type: 'http', scheme: string, bearerFormat?: string, description?: string }
  | { type: 'mutualTLS', description?: string }
  | { type: 'oauth2', flows: Partial<Record<'implicit' | 'password' | 'clientCredentials' | 'authorizationCode', OAuthFlowObject>>, description?: string }
  | { type: 'openIdConnect', openIdConnectUrl: string, description?: string }

/** `Operation` object: an HTTP operation of a path. */
export interface OperationObject {
  operationId: string
  summary?: string
  description?: string
  tags?: string[]
  deprecated?: boolean
  externalDocs?: ExternalDocumentationObject
  parameters?: ParameterObject[]
  requestBody?: RequestBodyObject
  responses: Record<string, ResponseObject>
  security?: SecurityRequirementObject[]
}

/** HTTP verb that can be a Path Item key. */
export type HttpVerb = 'get' | 'put' | 'post' | 'delete' | 'options' | 'head' | 'patch'

/** `Path Item` object: operations of a path, by verb. */
export type PathItemObject = Partial<Record<HttpVerb, OperationObject>>

/** `Components` object: reusable schemas and security schemes. */
export interface ComponentsObject {
  schemas?: Record<string, JsonSchema>
  securitySchemes?: Record<string, SecuritySchemeObject>
}

/** Documento OpenAPI 3.1 raiz. */
export interface OpenAPIObject {
  openapi: string
  info: InfoObject
  servers?: ServerObject[]
  paths: Record<string, PathItemObject>
  components?: ComponentsObject
  security?: SecurityRequirementObject[]
  tags?: TagObject[]
  externalDocs?: ExternalDocumentationObject
}

/** Decimal digit (base of the status codes). */
type Digit = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9

/** HTTP status from `100` to `599` (as a string; numeric object keys match it). */
export type StatusCodeKey = `${1 | 2 | 3 | 4 | 5}${Digit}${Digit}`

/** Response key accepted in `.openapi({ responses })`: `200`, `'4XX'` or `'default'`. */
export type ResponseKey = StatusCodeKey | `${1 | 2 | 3 | 4 | 5}XX` | 'default'

/** Response described in full (the alternative is passing only the schema). */
export interface OpenApiResponseMeta {
  description?: string
  schema?: AnySchema | JsonSchema
  contentType?: string
  headers?: Record<string, HeaderObject>
}

/** Per-route metadata, written by `Method.openapi({...})` into `route.extensions.openapi`. */
export interface OpenApiRouteMeta {
  summary?: string
  description?: string
  tags?: string[]
  operationId?: string
  deprecated?: boolean
  /** Removes the route from the document. */
  hide?: boolean
  /** Overrides the global security; `[]` makes the route public. */
  security?: SecurityRequirementObject[]
  /** Object schema: each property becomes an `in: query` parameter. */
  query?: AnySchema
  /** Object schema: each property becomes an `in: header` parameter. */
  headers?: AnySchema
  /** Raw parameters, merged by (name, in). */
  parameters?: ParameterObject[]
  requestBody?: { description?: string, contentType?: string, required?: boolean }
  responses?: { [K in ResponseKey]?: AnySchema | OpenApiResponseMeta }
  externalDocs?: ExternalDocumentationObject
}

/** What the plugin reads from the request (compatible with `AsterRequest`). */
export interface OpenApiRequestLike {
  getMethod(): string
  getHeaders(): Record<string, string>
  url: { getPathname(): string }
}

/**
 * Extra headers of the plugin responses. `false` removes a default
 * header (e.g. `{ 'Content-Security-Policy': false }`).
 */
export type OpenApiHeaders = Record<string, string | false>

/** CSP nonce: fixed (discouraged: it becomes public) or generated per request. */
export type OpenApiNonce = string | ((request: OpenApiRequestLike) => string)

/** Configuration of the docs page (Scalar). */
export interface OpenApiDocsConfig {
  /** `<title>` of the page. Default: `info.title`. */
  title?: string
  /** URL of the Scalar standalone bundle. Default: jsDelivr with a pinned version. */
  cdn?: string
  /**
   * Subresource Integrity of `cdn` (`sha384-...`). Default: the hash of the pinned
   * bundle when `cdn` does not change; `false` omits the attribute.
   */
  integrity?: string | false
  /** Document URL. Default: `jsonPath`. */
  specUrl?: string
  /**
   * CSP nonce of both `<script>` tags. Prefer a function (a new value per
   * response): a fixed nonce becomes public in the HTML and protects nothing.
   */
  nonce?: OpenApiNonce
  /** Extra options passed to `Scalar.createApiReference`. */
  configuration?: Record<string, unknown>
  /** Headers of the page only (merged after `headers`). */
  headers?: OpenApiHeaders
}

/**
 * Access control of the endpoints. `true` serves, `false` answers 403 and an
 * `AsterResponse` is used as the response.
 */
export type OpenApiAuthorize = (request: OpenApiRequestLike, response: AsterResponse) => boolean | AsterResponse | Promise<boolean | AsterResponse>

/** Custom converter tried before the built-in ones (e.g. zod v4 with `z.toJSONSchema`). */
export type SchemaConvertHook = (schema: unknown) => JsonSchema | undefined

/** Plugin configuration. Every field is optional. */
export interface OpenApiConfig {
  info?: Partial<InfoObject>
  servers?: ServerObject[]
  tags?: TagObject[]
  externalDocs?: ExternalDocumentationObject
  securitySchemes?: Record<string, SecuritySchemeObject>
  /** Global security; a route can override it (`[]` makes it public). */
  security?: SecurityRequirementObject[]
  /** `middleware.name` → security applied to the routes that use that middleware. */
  middlewareSecurity?: Record<string, SecurityRequirementObject[]>
  /** `false` turns both endpoints off (the document stays in `app.openapi`). Default `true`. */
  enabled?: boolean
  /** Called before serving the JSON or the UI. */
  authorize?: OpenApiAuthorize
  /** Extra headers of both endpoints. */
  headers?: OpenApiHeaders
  /** JSON path. `false` disables it. Default `/openapi.json`. */
  jsonPath?: string | false
  /** Path of the UI. `false` disables it. Default `/docs`. */
  docsPath?: string | false
  docs?: OpenApiDocsConfig
  /** Adds 422 + `components.schemas.ErrorBody` to routes with a schema. Default `true`. */
  errorResponses?: boolean
  /** Omitted routes: a string compares the exact `entry.path`, a RegExp is tested (`g`/`y` flags are ignored). */
  exclude?: readonly (string | RegExp)[]
  convertSchema?: SchemaConvertHook
  /**
   * Infers the security of the route extensions without `.openapi()`: `.jwt()` and
   * `.auth()` become requirements (`bearerAuth` is registered in
   * `components.securitySchemes` if absent) and `.csrf()` documents the token
   * header on the mutating verbs. Default `true`; `false` turns it off.
   */
  autoSecurity?: boolean
}

/** Configuration with the defaults already applied (new objects, never the shared defaults). */
export interface ResolvedOpenApiOptions {
  info: InfoObject
  servers?: ServerObject[]
  tags: TagObject[]
  externalDocs?: ExternalDocumentationObject
  securitySchemes: Record<string, SecuritySchemeObject>
  security?: SecurityRequirementObject[]
  middlewareSecurity: Record<string, SecurityRequirementObject[]>
  enabled: boolean
  authorize?: OpenApiAuthorize
  headers: OpenApiHeaders
  jsonPath: string | false
  docsPath: string | false
  docs: {
    title: string
    cdn: string
    integrity: string | false
    specUrl?: string
    nonce?: OpenApiNonce
    configuration: Record<string, unknown>
    headers: OpenApiHeaders
  }
  errorResponses: boolean
  exclude: readonly (string | RegExp)[]
  convertSchema?: SchemaConvertHook
  autoSecurity: boolean
}

/** Minimal shape of a route read from `app.routes.list()`. */
export interface OpenApiRouteSource {
  readonly path: string
  readonly methods: readonly string[]
  /** Route state (`entry.definition`, read via `RouteInspector`). */
  readonly definition: {
    readonly name?: string
    readonly middlewares: readonly { readonly name: string }[]
    readonly extensions: { readonly openapi?: OpenApiRouteMeta, readonly multipart?: unknown, readonly [key: string]: unknown }
    readonly schema?: unknown
    readonly query?: unknown
    readonly params?: unknown
  }
}

/** Minimal logger used by the plugin (compatible with the core `Logger`). */
export interface OpenApiLogger {
  warn(message: string, details?: Record<string, unknown>): void
  debug(message: string, details?: Record<string, unknown>): void
}
