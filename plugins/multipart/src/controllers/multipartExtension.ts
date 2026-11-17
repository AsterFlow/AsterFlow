// Metade runtime de `.multipart(schema)`; os tipos estão em `types/asterflow.d.ts`.
import { MethodClass } from '@asterflow/router'
import type { InferMultipartRequestFragment } from '../types/inferRequest'
import type { MultipartFields } from '../types/multipart'

MethodClass.prototype.multipart = function <Fields extends MultipartFields>(this: MethodClass, schema: Fields) {
  return this.extend<InferMultipartRequestFragment<Fields>>({ multipart: schema })
}
