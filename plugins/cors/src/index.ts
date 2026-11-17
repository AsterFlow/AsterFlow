import { Plugin } from '@asterflow/plugin'
import * as pkg from '../package.json'
import './controllers/corsExtension'
import { CorsPolicy } from './controllers/CorsPolicy'
import { CorsRuntime } from './controllers/CorsRuntime'
import './types/asterflow.d.ts'
import type { CorsOptions } from './types/cors'

export * from './controllers/CorsPolicy'
export * from './types/cors'

/**
 * CORS conforme o Fetch Standard. Registre-o **antes** de plugins que recusam
 * requisições (auth, rate-limit): o preflight não leva credenciais.
 * Os cabeçalhos são gravados num `onSend` `{ final: true }`: valem para toda
 * resposta que sai (inclusive 404/422/500 e curto-circuitos de outros plugins).
 */
export const corsPlugin = Plugin
  .create({ name: 'cors' })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  .config<CorsOptions>(CorsPolicy.DEFAULTS)
  // Valida as opções (erro no `listen()`, não na primeira requisição) e loga os avisos.
  .on('beforeInitialize', (app, context, logger) => CorsRuntime.register(app, context, logger))
  .on('onRequest', (args) => CorsRuntime.handle(args))
  .on('onSend', (args) => CorsRuntime.finalize(args), { final: true })

export default corsPlugin
