import type { DefaultMethodProps, MethodProps } from '@asterflow/router'
import type { ProxyTarget, ProxyTargetValue } from './proxy'

/** `.proxy(target)` no builder: a rota passa a ser encaminhada ao upstream. */
declare module '@asterflow/router' {
  interface RouteExtensions {
    proxy?: ProxyTarget
  }

  interface MethodClass<
    Props extends MethodProps = DefaultMethodProps
  > {
    proxy(target: ProxyTargetValue | ProxyTarget): MethodClass<Props>
  }
}
