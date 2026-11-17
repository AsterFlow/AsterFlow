import type { DefaultMethodProps, MethodProps } from '@asterflow/router'
import type { OpenApiRouteMeta } from './openapi'

/** `.openapi({...})` no builder: só metadados do documento, o request não muda. */
declare module '@asterflow/router' {
  interface RouteExtensions {
    openapi?: OpenApiRouteMeta
  }

  interface MethodClass<
    Props extends MethodProps = DefaultMethodProps
  > {
    openapi(meta: OpenApiRouteMeta): MethodClass<Props>
  }
}
