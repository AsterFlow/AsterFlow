// Runtime half of `.proxy(target)`; the types are in `types/asterflow.d.ts`.
import { RouteInspector } from '@asterflow/router'
import type { ProxyTarget, ProxyTargetValue } from '../types/proxy'

RouteInspector.addMethod('proxy', function (target: ProxyTargetValue | ProxyTarget) {
  const options: ProxyTarget = typeof target === 'object' && !(target instanceof URL) ? target : { target }
  // `rawBody`: no other plugin may parse the body, which is streamed to the upstream.
  return RouteInspector.extend(this, { proxy: options, servedBy: 'http-proxy', rawBody: true })
})
