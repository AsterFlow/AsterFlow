import type { SchemaConverter } from '../controllers/SchemaConverter'
import type { OpenApiRouteMeta, ParameterObject, PathItemObject, RequestBodyObject, ResponseObject, SecurityRequirementObject, TagObject } from './openapi'

/** Field criterion of `@asterflow/multipart` (only what matters to the document). */
export interface MultipartFieldLike {
  required?: boolean
  multiple?: boolean
}

/** Route options of `.jwt()`/`.auth()` (only what matters to the document). */
export interface GuardOptionsLike {
  strategies?: readonly string[]
  scopes?: readonly string[]
  optional?: boolean
}

/** Origin of an operation: explicit `.openapi()` or automatic inclusion. */
export type Origin = 'explicit' | 'all'

/** State of a single `build()` run. */
export interface BuildState {
  converter: SchemaConverter
  paths: Record<string, PathItemObject>
  origins: Map<string, Origin>
  skeletons: Map<string, string>
  operationIds: Set<string>
  tags: TagObject[]
  reserved: Set<string>
  usesErrorBody: boolean
  /** Inferred schemes (`autoSecurity`) used and not declared yet. */
  inferredSchemes: Set<string>
}

/** Parts of an operation that depend neither on the verb nor on the path variant. */
export interface RouteParts {
  meta: OpenApiRouteMeta
  name?: string
  parameters: ParameterObject[]
  requestBody?: RequestBodyObject
  responses: Record<string, ResponseObject>
  security?: SecurityRequirementObject[]
  /** CSRF token header (`.csrf()`), documented only on the mutating verbs. */
  csrfHeader?: string
}
