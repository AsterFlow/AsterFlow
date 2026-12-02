import type { DefaultMethodProps, MethodProps } from '@asterflow/router'
import type { OpenApiRouteMeta } from './openapi'

/** `.openapi({...})` on the builder: only document metadata, the request does not change. */
declare module '@asterflow/router' {
  interface RouteExtensions {
    /** OpenAPI metadata of the route, set by `.openapi({...})`. */
    openapi?: OpenApiRouteMeta
  }

  interface MethodClass<
    Props extends MethodProps = DefaultMethodProps
  > {
    /** Attaches OpenAPI metadata to the route; the request does not change. */
    openapi(meta: OpenApiRouteMeta): MethodClass<Props>
  }
}
