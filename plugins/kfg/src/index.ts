import type { KfgSchema, StandardKfg } from './types/kfg'
import { validate } from './validator'

export type { KfgSchema, StandardKfg } from './types/kfg'

/**
 * Makes a schema of the `c` builder of kfg a [Standard Schema](https://standardschema.dev), so
 * routes, cookies and WebSocket messages validate with it. The schema object itself is
 * returned, so `@asterflow/openapi` still reads it as JSON Schema.
 *
 * @param schema - Schema built with `c`.
 * @returns The same schema, typed as a Standard Schema with the output of `c`.
 * @example
 * ```ts
 * import { c } from 'kfg'
 * import { kfg } from '@asterflow/kfg'
 *
 * Method.type('post').schema(kfg(c.object({ name: c.string() }))).handler(({ schema }) => ...)
 * ```
 */
export function kfg<const S extends KfgSchema>(schema: S): StandardKfg<S> {
  if (!Object.hasOwn(schema, '~standard')) {
    Object.defineProperty(schema, '~standard', {
      value: { version: 1, vendor: 'kfg', validate: (value: unknown) => validate(schema, value) }
    })
  }
  return schema as StandardKfg<S>
}
