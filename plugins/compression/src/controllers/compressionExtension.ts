// Metade runtime de `.compression(options)`; os tipos estão em `types/asterflow.d.ts`.
import { MethodClass } from '@asterflow/router'
import type { RouteCompressionOptions } from '../types/compression'
import { Compressor } from './Compressor'

MethodClass.prototype.compression = function (this: MethodClass, options: RouteCompressionOptions | false) {
  // Valida na definição da rota: um nível inválido falha no boot, não a cada request.
  if (options !== false) Compressor.validate(options)
  return this.extend({ compression: options })
}
