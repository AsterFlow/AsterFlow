// Runtime half of `.openapi(meta)`; the types are in `types/asterflow.d.ts`.
import { RouteInspector } from '@asterflow/router'
import type { OpenApiRouteMeta } from '../types/openapi'

RouteInspector.addMethod('openapi', function (meta: OpenApiRouteMeta) {
  return RouteInspector.extend(this, { openapi: meta })
})
