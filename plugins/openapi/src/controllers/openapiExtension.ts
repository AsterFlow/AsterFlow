// Metade runtime de `.openapi(meta)`; os tipos estão em `types/asterflow.d.ts`.
import { MethodClass } from '@asterflow/router'
import type { OpenApiRouteMeta } from '../types/openapi'

MethodClass.prototype.openapi = function (this: MethodClass, meta: OpenApiRouteMeta) {
  return this.extend({ openapi: meta })
}
