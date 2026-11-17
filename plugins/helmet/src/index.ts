import { Plugin } from '@asterflow/plugin'
import './controllers/helmetExtension'
import { HelmetResponse } from './controllers/HelmetResponse'
import { HelmetRuntime } from './controllers/HelmetRuntime'
import './types/asterflow.d.ts'
import type { HelmetOptions } from './types/helmet'

export * from './controllers/ContentSecurityPolicy'
export * from './controllers/HelmetHeaders'
export * from './controllers/HelmetPolicy'
export * from './types/helmet'

/**
 * Cabeçalhos de segurança no estilo helmet em toda resposta (404/422/500 e
 * curtos-circuitos inclusos), pré-calculados uma vez por app e por rota.
 * Defaults iguais aos do helmet v8; cada cabeçalho pode ser configurado ou
 * desligado, e `.helmet()` sobrescreve por rota.
 * `HelmetResponse`/`HelmetRuntime` são internos (não exportados).
 */
export const helmetPlugin = Plugin
  .create({ name: 'helmet' })
  // Fonte única das decorações: `HelmetRuntime` as separa das opções no `register`.
  .decorate('creator', HelmetRuntime.DECORATIONS.creator)
  .decorate('version', HelmetRuntime.DECORATIONS.version)
  // `{}`: o merge do `build()` é raso, então os defaults são resolvidos por `HelmetPolicy`.
  .config<HelmetOptions>({})
  .mixin(HelmetResponse)
  // Valida as opções (erro no `listen()`, não na primeira requisição) e loga os avisos.
  .on('beforeInitialize', (app, context, logger) => HelmetRuntime.register(app, context, logger))
  .on('onRequest', (args) => HelmetRuntime.handle(args))

export default helmetPlugin
