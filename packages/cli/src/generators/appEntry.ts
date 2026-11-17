import type { AdapterDefinition } from '../registry/adapters'
import type { PluginDefinition } from '../registry/plugins'

export interface AppEntryOptions {
  adapter: AdapterDefinition
  plugins: PluginDefinition[]
  stub: boolean
}

export function generateEntry({ adapter, plugins, stub }: AppEntryOptions): string {
  const usesFs = plugins.some((plugin) => plugin.id === 'fs')
  const helloRoute = !usesFs && stub

  const imports = [
    'import { AsterFlow } from \'asterflow\'',
    'import { adapters } from \'@asterflow/adapter\'',
    ...adapter.imports,
    ...plugins.map((plugin) => `import { ${plugin.importName} } from '${plugin.packageName}'`),
    ...(helloRoute ? ['import { Method } from \'@asterflow/router\''] : []),
    // Importado por último, de propósito: plugins como `@asterflow/multipart`
    // instalam chain methods (ex. `.multipart(...)`) como efeito colateral.
    // `./routes.gen` registra `globalThis.__ASTERFLOW_ROUTES__`, então o
    // import é por side-effect para o bundler incluir as rotas.
    ...(usesFs ? ['import \'./routes.gen\''] : [])
  ]

  const chain = [
    ...plugins.map((plugin) => plugin.useSnippet.replace(/^\./, '')),
    ...(helloRoute ? ['controller(Method.type(Method.GET).handler(({ response }) => response.success({ message: \'Hello from AsterFlow!\', data: {} })))'] : []),
    `listen${adapter.listenCall}`
  ]

  const preamble = adapter.preamble ? `${adapter.preamble}\n\n` : ''

  return `${imports.join('\n')}

${preamble}export default new AsterFlow({ driver: ${adapter.driverExpression} })
  .${chain.join('\n  .')}
`
}
