// Metade runtime de `.cookies(schema, { signed })`; os tipos estão em `types/asterflow.d.ts`.
import { MethodClass, type AnySchema } from '@asterflow/router'
import type { InferCookieRequestFragment } from '../types/inferRequest'

MethodClass.prototype.cookies = function <const S extends AnySchema>(this: MethodClass, schema: S, options?: { signed?: readonly string[] }) {
  return this.extend<InferCookieRequestFragment<S>>({ cookies: { schema, signed: [...options?.signed ?? []] } })
}
