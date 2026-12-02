import type { AnySchema, InferSchema } from '@asterflow/router'

// Internal detail: `ExtendedRequest` omits the ambient `cookies` before the intersection.
/**
 * Request fields added by `.cookies(schema)`: `request.cookies` typed as the schema output.
 */
export type InferCookieRequestFragment<S extends AnySchema> = { cookies: InferSchema<S> }
