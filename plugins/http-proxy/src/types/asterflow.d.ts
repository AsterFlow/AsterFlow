import type { DefaultMethodProps, MethodProps } from '@asterflow/router'
import type { ProxyTarget, ProxyTargetValue } from './proxy'

/** `.proxy(target)` on the builder: the route is forwarded to the upstream. */
declare module '@asterflow/router' {
  /** Route extension: target declared via `.proxy()`. */
  interface RouteExtensions {
    /** Proxy target of this route. */
    proxy?: ProxyTarget
  }

  /** Method builder with `.proxy(target)`. */
  interface MethodClass<
    Props extends MethodProps = DefaultMethodProps
  > {
    /** Forwards the route to the upstream `target`. */
    proxy(target: ProxyTargetValue | ProxyTarget): MethodClass<Props>
  }
}
