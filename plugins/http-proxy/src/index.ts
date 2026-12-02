import { Plugin } from '@asterflow/plugin'
import * as pkg from '../package.json'
import './controllers/proxyExtension'
import { ProxyRuntime } from './controllers/ProxyRuntime'
import './types/asterflow.d.ts'
import type { HttpProxyConfig } from './types/proxy'

export { ProxyError, ProxyErrorCodes } from './controllers/ProxyError'
export type * from './types/proxy'

/**
 * Forwards requests to upstream servers. The hook runs after the other `onRequest`
 * hooks whatever the registration order, so `auth`, `jwt`, `csrf`, `rate-limit` and
 * user guards see a request before it leaves the app.
 */
export const httpProxyPlugin = Plugin
  .create({ name: 'http-proxy', flatten: false })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  .config<HttpProxyConfig>({ routes: {}, defaults: {} })
  .on('beforeInitialize', (args) => ProxyRuntime.register(args))
  .on('onRequest', (args) => ProxyRuntime.handle(args), { order: 'last', priority: -1000 })

export default httpProxyPlugin
