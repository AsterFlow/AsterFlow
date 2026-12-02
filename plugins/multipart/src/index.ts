import { Plugin } from '@asterflow/plugin'
import * as pkg from '../package.json'
import './controllers/multipartExtension'
import { MultipartRequest } from './controllers/MultipartRequest'
import { MultipartRuntime } from './controllers/MultipartRuntime'
import { MultipartOptions } from './controllers/MultipartOptions'
import './types/asterflow.d.ts'
import { DEFAULT_CONFIG } from './utils/config'
import type { MultipartConfig } from './types/multipart'

export * from './controllers/MultipartError'
export * from './controllers/MultipartParser'
export * from './controllers/MultipartRequest'
export * from './types/inferRequest'
export * from './types/mime'
export * from './types/multipart'
export type { MultipartRequestLike } from './types/multipartParser'
export { DEFAULT_CONFIG, resolveConfig } from './utils/config'

export const multipartPlugin = Plugin
  .create({ name: 'multipart', flatten: false })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  .config<MultipartConfig>(DEFAULT_CONFIG)
  .mixin(MultipartRequest)
  // An invalid option fails `listen()`, not the first upload.
  .on('beforeInitialize', ({ context }) => MultipartOptions.config(context))
  .on('onRequest', (args) => MultipartRuntime.handle(args))
  // `onFinal` runs once for every response, including short-circuits and handlers that threw.
  .on('onFinal', (args) => MultipartRuntime.cleanup(args))

export default multipartPlugin
