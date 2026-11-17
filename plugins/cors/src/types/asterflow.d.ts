import type { DefaultMethodProps, MethodProps } from '@asterflow/router'
import type { CorsRouteOptions } from './cors'

/** `.cors(options)` no builder: sobrescreve a config global na rota, ou `false` desliga o CORS nela. */
declare module '@asterflow/router' {
  interface RouteExtensions {
    cors?: CorsRouteOptions
  }

  interface MethodClass<
    Props extends MethodProps = DefaultMethodProps
  > {
    cors(options: CorsRouteOptions): MethodClass<Props>
  }
}
