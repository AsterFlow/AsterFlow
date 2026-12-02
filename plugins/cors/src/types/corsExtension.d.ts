import type { DefaultMethodProps, MethodProps } from '@asterflow/router'
import type { CorsRouteOptions } from './cors'

/** Augmentation of `@asterflow/router` with the route extensions of the CORS plugin. */
declare module '@asterflow/router' {
  /** Route extensions of the CORS plugin. */
  interface RouteExtensions {
    /** CORS options of the route, or `false` to turn it off. */
    cors?: CorsRouteOptions
  }

  /** Route builder with the `.cors(...)` method. */
  interface MethodClass<
    Props extends MethodProps = DefaultMethodProps
  > {
    /** Overrides the global CORS config on this route, or `false` turns CORS off there. */
    cors(options: CorsRouteOptions): MethodClass<Props>
  }
}
