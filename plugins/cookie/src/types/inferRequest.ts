import type { AnySchema, InferSchema } from '@asterflow/router'

/**
 * Extensão do `request` numa rota com `.cookies(schema)`: `cookies` tipado pelo
 * schema. `ExtendedRequest` omite o `cookies` ambiente antes da interseção.
 */
export type InferCookieRequestFragment<S extends AnySchema> = { cookies: InferSchema<S> }
