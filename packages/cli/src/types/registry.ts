/** Definition of a runtime supported by the scaffolding. */
export interface RuntimeDefinition {
  /** Key of `RUNTIMES`, and the command that runs the bundled `dist/index.mjs` in the `start` script. */
  id: 'bun' | 'node'
  label: string
}
