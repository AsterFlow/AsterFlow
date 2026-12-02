import type { DefaultMethodProps, MethodProps } from '@asterflow/router'
import type { RouteCompressionOptions } from './compression'

/** `.compression(options)` on the builder: overrides the global config on the route, or `false` turns compression off there. */
declare module '@asterflow/router' {
  interface RouteExtensions {
    /** Compression overrides of the route; `false` turns it off. */
    compression?: RouteCompressionOptions | false
  }

  interface MethodClass<
    Props extends MethodProps = DefaultMethodProps
  > {
    /** Overrides the global compression config on this route; `false` turns it off. */
    compression(options: RouteCompressionOptions | false): MethodClass<Props>
  }
}
