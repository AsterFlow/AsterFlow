// Tipos do documento OpenAPI 3.1 (subconjunto usado pelo plugin) e da configuração.
// Arquivo só de tipos: nada aqui existe em runtime.
import type { AsterResponse } from '@asterflow/response'
import type { AnySchema } from '@asterflow/router'

/** JSON Schema 2020-12 (dialeto base do OpenAPI 3.1). Aberto para palavras-chave extras. */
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

export interface ContactObject { name?: string, url?: string, email?: string }
export interface LicenseObject { name: string, identifier?: string, url?: string }

export interface InfoObject {
  title: string
  version: string
  summary?: string
  description?: string
  termsOfService?: string
  contact?: ContactObject
  license?: LicenseObject
}

export interface ServerVariableObject { enum?: string[], default: string, description?: string }
export interface ServerObject { url: string, description?: string, variables?: Record<string, ServerVariableObject> }
export interface ExternalDocumentationObject { url: string, description?: string }
export interface TagObject { name: string, description?: string, externalDocs?: ExternalDocumentationObject }

export type ParameterLocation = 'query' | 'header' | 'path' | 'cookie'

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

export interface HeaderObject {
  description?: string
  required?: boolean
  schema?: JsonSchema
}

export interface MediaTypeObject {
  schema?: JsonSchema
  example?: unknown
}

export interface RequestBodyObject {
  description?: string
  required?: boolean
  content: Record<string, MediaTypeObject>
}

export interface ResponseObject {
  description: string
  headers?: Record<string, HeaderObject>
  content?: Record<string, MediaTypeObject>
}

/** Nome do esquema de segurança → escopos. `{}` permite acesso anônimo. */
export type SecurityRequirementObject = Record<string, string[]>

export interface OAuthFlowObject {
  authorizationUrl?: string
  tokenUrl?: string
  refreshUrl?: string
  scopes: Record<string, string>
}

export type SecuritySchemeObject =
  | { type: 'apiKey', name: string, in: 'query' | 'header' | 'cookie', description?: string }
  | { type: 'http', scheme: string, bearerFormat?: string, description?: string }
  | { type: 'mutualTLS', description?: string }
  | { type: 'oauth2', flows: Partial<Record<'implicit' | 'password' | 'clientCredentials' | 'authorizationCode', OAuthFlowObject>>, description?: string }
  | { type: 'openIdConnect', openIdConnectUrl: string, description?: string }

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

export type HttpVerb = 'get' | 'put' | 'post' | 'delete' | 'options' | 'head' | 'patch'

export type PathItemObject = Partial<Record<HttpVerb, OperationObject>>

export interface ComponentsObject {
  schemas?: Record<string, JsonSchema>
  securitySchemes?: Record<string, SecuritySchemeObject>
}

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

type Digit = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9

/** Status HTTP de `100` a `599` (como string; chaves numéricas de objeto casam com ela). */
export type StatusCodeKey = `${1 | 2 | 3 | 4 | 5}${Digit}${Digit}`

/** Chave de resposta aceita em `.openapi({ responses })`: `200`, `'4XX'` ou `'default'`. */
export type ResponseKey = StatusCodeKey | `${1 | 2 | 3 | 4 | 5}XX` | 'default'

/** Resposta descrita por extenso (a alternativa é passar só o schema). */
export interface OpenApiResponseMeta {
  description?: string
  schema?: AnySchema | JsonSchema
  contentType?: string
  headers?: Record<string, HeaderObject>
}

/** Metadados por rota, gravados por `Method.openapi({...})` em `route.extensions.openapi`. */
export interface OpenApiRouteMeta {
  summary?: string
  description?: string
  tags?: string[]
  operationId?: string
  deprecated?: boolean
  /** Remove a rota do documento. */
  hide?: boolean
  /** Sobrescreve a segurança global; `[]` torna a rota pública. */
  security?: SecurityRequirementObject[]
  /** Schema de objeto: cada propriedade vira um parâmetro `in: query`. */
  query?: AnySchema
  /** Schema de objeto: cada propriedade vira um parâmetro `in: header`. */
  headers?: AnySchema
  /** Parâmetros crus, mesclados por (name, in). */
  parameters?: ParameterObject[]
  requestBody?: { description?: string, contentType?: string, required?: boolean }
  responses?: { [K in ResponseKey]?: AnySchema | OpenApiResponseMeta }
  externalDocs?: ExternalDocumentationObject
}

/** O que o plugin lê da requisição (compatível com `AsterRequest`). */
export interface OpenApiRequestLike {
  getMethod(): string
  getHeaders(): Record<string, string>
  url: { getPathname(): string }
}

/**
 * Cabeçalhos extras das respostas do plugin. `false` remove um cabeçalho
 * padrão (ex.: `{ 'Content-Security-Policy': false }`).
 */
export type OpenApiHeaders = Record<string, string | false>

/** Nonce CSP: fixo (desencorajado: vira público) ou gerado por requisição. */
export type OpenApiNonce = string | ((request: OpenApiRequestLike) => string)

/** Configuração da página de docs (Scalar). */
export interface OpenApiDocsConfig {
  /** `<title>` da página. Default: `info.title`. */
  title?: string
  /** URL do bundle standalone do Scalar. Default: jsDelivr com versão fixa. */
  cdn?: string
  /**
   * Subresource Integrity do `cdn` (`sha384-...`). Default: o hash do bundle
   * fixado quando `cdn` não muda; `false` omite o atributo.
   */
  integrity?: string | false
  /** URL do documento. Default: `jsonPath`. */
  specUrl?: string
  /**
   * Nonce CSP das duas tags `<script>`. Prefira uma função (um valor novo por
   * resposta): um nonce fixo fica público no HTML e não protege nada.
   */
  nonce?: OpenApiNonce
  /** Opções extras repassadas a `Scalar.createApiReference`. */
  configuration?: Record<string, unknown>
  /** Cabeçalhos só da página (mesclados depois de `headers`). */
  headers?: OpenApiHeaders
}

/**
 * Controle de acesso aos endpoints. `true` serve, `false` responde 403 e uma
 * `AsterResponse` é usada como resposta.
 */
export type OpenApiAuthorize = (request: OpenApiRequestLike, response: AsterResponse) => boolean | AsterResponse | Promise<boolean | AsterResponse>

/** Conversor customizado tentado antes dos embutidos (ex.: zod v4 com `z.toJSONSchema`). */
export type SchemaConvertHook = (schema: unknown) => JsonSchema | undefined

/** Configuração do plugin. Todo campo é opcional. */
export interface OpenApiConfig {
  info?: Partial<InfoObject>
  servers?: ServerObject[]
  tags?: TagObject[]
  externalDocs?: ExternalDocumentationObject
  securitySchemes?: Record<string, SecuritySchemeObject>
  /** Segurança global; uma rota pode sobrescrever (`[]` a torna pública). */
  security?: SecurityRequirementObject[]
  /** `middleware.name` → segurança aplicada às rotas que usam esse middleware. */
  middlewareSecurity?: Record<string, SecurityRequirementObject[]>
  /** `false` desliga os dois endpoints (o documento continua em `app.openapi`). Default `true`. */
  enabled?: boolean
  /** Chamado antes de servir o JSON ou a UI. */
  authorize?: OpenApiAuthorize
  /** Cabeçalhos extras dos dois endpoints. */
  headers?: OpenApiHeaders
  /** Caminho do JSON. `false` desativa. Default `/openapi.json`. */
  jsonPath?: string | false
  /** Caminho da UI. `false` desativa. Default `/docs`. */
  docsPath?: string | false
  docs?: OpenApiDocsConfig
  /** Adiciona 422 + `components.schemas.ErrorBody` às rotas com schema. Default `true`. */
  errorResponses?: boolean
  /** Rotas omitidas: string compara `entry.path` exato, RegExp é testada (flags `g`/`y` são ignoradas). */
  exclude?: readonly (string | RegExp)[]
  convertSchema?: SchemaConvertHook
}

/** Configuração já com defaults aplicados (objetos novos, nunca os defaults compartilhados). */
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
}

/** Formato mínimo de uma rota lida de `app.routes()`. */
export interface OpenApiRouteSource {
  readonly path: string
  readonly methods: readonly string[]
  readonly route: {
    readonly name?: string
    readonly middlewares: readonly { readonly name: string }[]
    readonly extensions: { readonly openapi?: OpenApiRouteMeta, readonly multipart?: unknown, readonly [key: string]: unknown }
    getSchema(): unknown
  }
}

/** Logger mínimo usado pelo plugin (compatível com o `Logger` do core). */
export interface OpenApiLogger {
  warn(message: string, details?: Record<string, unknown>): void
  debug(message: string, details?: Record<string, unknown>): void
}
