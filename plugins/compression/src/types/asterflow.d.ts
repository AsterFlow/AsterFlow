import type { DefaultMethodProps, MethodProps } from '@asterflow/router'
import type { RouteCompressionOptions } from './compression'

/** `.compression(options)` no builder: sobrescreve a config global na rota, ou `false` desliga a compressão nela. */
declare module '@asterflow/router' {
  interface RouteExtensions {
    compression?: RouteCompressionOptions | false
  }

  interface MethodClass<
    Props extends MethodProps = DefaultMethodProps
  > {
    compression(options: RouteCompressionOptions | false): MethodClass<Props>
  }
}
