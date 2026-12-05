import type { JsonSchema, SchemaConvertHook } from './openapi'

/** Options of `SchemaConverter`. */
export interface SchemaConverterOptions {
  /** Tried before the built-in converters; `undefined` falls back to the built-in one. */
  custom?: SchemaConvertHook
  /** Destination of the recursive schemas (`z.lazy`, getters), usually `components.schemas`. */
  components?: Record<string, JsonSchema>
}
