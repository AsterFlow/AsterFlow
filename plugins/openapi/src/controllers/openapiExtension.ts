// Runtime half of `.openapi(meta)`; the types are in `types/asterflow.d.ts`.
import { extend, augment } from '@asterflow/router'
import type { OpenApiRouteMeta } from '../types/openapi'

augment('openapi', function (meta: OpenApiRouteMeta) {
  return extend(this, { openapi: meta })
})
