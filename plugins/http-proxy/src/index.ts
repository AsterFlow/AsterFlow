import { Plugin } from '@asterflow/plugin'
import * as pkg from '../package.json'
import './controllers/proxyExtension'
import { ProxyRouter } from './controllers/ProxyRouter'
import './types/asterflow.d.ts'
import type { HttpProxyConfig } from './types/proxy'

export { HttpProxy, type ProxyRoute } from './controllers/HttpProxy'
export { ProxyError } from './controllers/ProxyError'
export { ProxyRouter, type ProxyMatch } from './controllers/ProxyRouter'
export * from './types/proxy'

/**
 * Um `ProxyRouter` por app (chave: o contexto do plugin naquele app), montado
 * no `beforeInitialize`: config inválida faz o `listen()` falhar.
 */
const routers = new WeakMap<HttpProxyConfig, ProxyRouter>()
/** Cria e guarda o router do contexto (também o fallback se o `beforeInitialize` não rodou). */
const register = (context: HttpProxyConfig, logger: ConstructorParameters<typeof ProxyRouter>[1]): ProxyRouter => {
  const proxyRouter = new ProxyRouter(context, logger)
  routers.set(context, proxyRouter)
  return proxyRouter
}

export const httpProxyPlugin = Plugin
  .create({ name: 'http-proxy' })
  .decorate('creator', 'Ashu11-A')
  .decorate('version', pkg.version)
  .config<HttpProxyConfig>({ routes: {}, defaults: {} })
  .on('beforeInitialize', (app, context, logger) => {
    const proxyRouter = register(context, logger)
    // Valida (e já cria) os `.proxy()` das rotas registradas.
    for (const entry of app.routes()) {
      const declared = entry.route.extensions.proxy
      if (declared) proxyRouter.forRoute(declared)
    }
  })
  // `onRequest` roda antes do 404 e do `getBody()` do core: o corpo segue em
  // streaming e prefixos do mapa não precisam de rota registrada.
  .on('onRequest', async ({ request, response, router, context, logger }) => {
    const declared = router?.route.extensions.proxy
    const proxyRouter = routers.get(context) ?? register(context, logger)
    const raw = request.getPath()
    // Caminho rápido: sem `.proxy()` e sem prefixo possível, nada a fazer.
    if (!declared && !proxyRouter.mayMatch(raw)) return
    const pathname = ProxyRouter.resolvePath(raw)
    const search = request.getSearch()
    // Uma rota com `.proxy()` vence o mapa `routes`.
    if (declared) return proxyRouter.forRoute(declared).forward(request, response, { rest: pathname, search })
    const match = proxyRouter.match(pathname)
    if (!match) return
    return match.proxy.forward(request, response, { prefix: match.stripped, rest: match.rest, search })
  })

export default httpProxyPlugin
