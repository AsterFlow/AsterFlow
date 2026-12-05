// Runtime half of `.proxy(target)`; the types are in `types/asterflow.d.ts`.
import { extend, augment } from '@asterflow/router'
import type { ProxyTarget, ProxyTargetValue } from '../types/proxy'

augment('proxy', function (target: ProxyTargetValue | ProxyTarget) {
  const options: ProxyTarget = typeof target === 'object' && !(target instanceof URL) ? target : { target }
  // `rawBody`: no other plugin may parse the body, which is streamed to the upstream.
  return extend(this, { proxy: options, servedBy: 'http-proxy', rawBody: true })
})
