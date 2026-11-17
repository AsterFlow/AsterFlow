// Metade runtime de `.proxy(target)`; os tipos estão em `types/asterflow.d.ts`.
import { MethodClass } from '@asterflow/router'
import type { ProxyTarget, ProxyTargetValue } from '../types/proxy'

MethodClass.prototype.proxy = function (this: MethodClass, target: ProxyTargetValue | ProxyTarget) {
  const options: ProxyTarget = typeof target === 'object' && !(target instanceof URL) ? target : { target }
  return this.extend({ proxy: options })
}
