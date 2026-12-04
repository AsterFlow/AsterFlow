/** Definition of an adapter supported by the scaffolding. */
export interface AdapterDefinition {
  /** Key of `adapters`, and the command that runs the bundled `dist/index.mjs` in the `start` script. */
  id: 'bun' | 'node'
  label: string
}
