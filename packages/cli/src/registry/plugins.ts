export interface PluginDefinition {
  id: string
  packageName: string
  description: string
  /** Binding name imported from the plugin's package, e.g. `multipartPlugin`. */
  importName: string
  /** Appended as a `.use(...)` call in the generated `app` chain. */
  useSnippet: string
  /** Printed by `add`/`init` after wiring - anything the user still has to do by hand. */
  usageNote: string
}

export const PLUGIN_REGISTRY: Record<string, PluginDefinition> = {
  fs: {
    id: 'fs',
    packageName: '@asterflow/fs',
    description: 'File system-based routing - routes are discovered from a routes/ directory.',
    importName: 'fsRoutingPlugin',
    useSnippet: '.use(fsRoutingPlugin)',
    usageNote: 'Run `asterflow generate` (or `asterflow generate --watch`) after adding/removing files under src/routes/ - it writes src/routes.gen.ts, which registers `globalThis.__ASTERFLOW_ROUTES__` via side-effect import.'
  },
  multipart: {
    id: 'multipart',
    packageName: '@asterflow/multipart',
    description: 'multipart/form-data parsing (file uploads), with per-route type-safe field criteria.',
    importName: 'multipartPlugin',
    useSnippet: '.use(multipartPlugin, { limits: { fileSize: 10 * 1024 * 1024 } })',
    usageNote: 'Build upload routes with Method.type(Method.POST).multipart({...}).handler(...) - see src/routes/upload.ts for a working example.'
  }
}
