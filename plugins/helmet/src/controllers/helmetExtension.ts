// Metade runtime de `.helmet(options)`; os tipos estão em `types/asterflow.d.ts`.
import { MethodClass } from '@asterflow/router'
import type { HelmetRouteOptions } from '../types/helmet'

MethodClass.prototype.helmet = function (this: MethodClass, options: HelmetRouteOptions) {
  // A forma é checada na definição da rota (o conteúdo, no `listen()`): `.helmet(true)` de JS sem tipos falha aqui.
  if (options !== false && (typeof options !== 'object' || options === null || Array.isArray(options))) {
    throw new TypeError('helmet: .helmet() takes false or an options object')
  }
  return this.extend({ helmet: options })
}
