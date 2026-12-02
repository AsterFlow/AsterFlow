// Runtime half of `.multipart(schema)`; the types are in `types/asterflow.d.ts`.
import { RouteInspector, type MethodClass } from '@asterflow/router'
import type { MultipartFields } from '../types/multipart'
import { MultipartOptions } from './MultipartOptions'

RouteInspector.addMethod('multipart', function (this: MethodClass, schema: MultipartFields) {
  MultipartOptions.fields(schema)
  return RouteInspector.extend(this, { multipart: schema, requiredPlugins: ['multipart'] })
})
