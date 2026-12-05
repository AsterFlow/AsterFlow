// Runtime half of `.cookies(schema, { signed })`; the types are in `types/asterflow.d.ts`.
import { extend, augment, type MethodClass, vendor, type AnySchema } from '@asterflow/router'
import type { InferCookieRequestFragment } from '../types/cookieExtension'
import * as CookieState from './CookieState'

augment('cookies', function <const S extends AnySchema>(this: MethodClass, schema: S, options?: { signed?: readonly string[] }) {
  // An unsupported schema is a programming error: it fails at route definition.
  vendor(schema)
  return extend<InferCookieRequestFragment<S>>(this, { cookies: { schema, signed: [...options?.signed ?? []] }, requiredPlugins: [CookieState.PLUGIN_NAME] })
})
