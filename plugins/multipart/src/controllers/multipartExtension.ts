// Runtime half of `.multipart(schema)`; the types are in `types/asterflow.d.ts`.
import { extend, augment, type MethodClass } from '@asterflow/router'
import type { MultipartFields } from '../types/multipart'
import { MultipartOptions } from './MultipartOptions'

augment('multipart', function (this: MethodClass, schema: MultipartFields) {
  MultipartOptions.fields(schema)
  return extend(this, { multipart: schema, requiredPlugins: ['multipart'] })
})
