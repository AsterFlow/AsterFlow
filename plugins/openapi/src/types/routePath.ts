import type { ParameterObject } from './openapi'

/** An OpenAPI `paths` key with the `in: path` parameters it declares. */
export interface RoutePathVariant {
  /** Key of the path in OpenAPI format (`/users/{id}`). */
  key: string
  /** `in: path` parameters declared by the key. */
  parameters: ParameterObject[]
}

/** Already parsed segment of a route template. */
export interface ParsedSegment {
  /** Literal text (`users`) or `undefined` when the segment is a parameter. */
  literal?: string
  /** `in: path` parameter when the segment is dynamic. */
  parameter?: ParameterObject
  /** Whether the segment is optional. */
  optional: boolean
}
