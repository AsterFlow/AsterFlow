import { Method, RouteMethodBuilder } from '@asterflow/router'
import type { AnyRouteMethodBuilder, MethodClass } from '@asterflow/router'
import type { MultipartFields } from '../types/multipart'

let installed = false

/**
 * Runtime half of `.multipart(schema)`, declared in `types/asterflow.d.ts`
 * (declaration merging is types-only). Called from `index.ts`; its return
 * value is threaded into `.decorate(...)` rather than called as a bare
 * statement because Bun's transpiler dead-code-eliminates a side-effecting
 * call whose result isn't otherwise used.
 */
export function installExtension(): true {
  if (installed) return true
  installed = true

  // `MethodClass<any>`, not the narrow `AnyMethod` (`Method<any>`) - this
  // assigns onto `MethodClass.prototype` (`Method` is that class at
  // runtime), and only `MethodClass` still has `.extend(...)` in scope.
  Method.prototype.multipart = function (
    this: MethodClass<any>,
    schema: MultipartFields
  ) {
    return this.extend({}, { multipart: schema })
  }

  RouteMethodBuilder.prototype.multipart = function (
    this: AnyRouteMethodBuilder,
    schema: MultipartFields
  ) {
    return this.extend({}, { multipart: schema })
  }

  return true
}
