/** Definition of an adapter supported by the scaffolding. */
export interface AdapterDefinition {
  id: string
  label: string
  /** npm packages the generated entry imports, with their ranges (none for bun/node). */
  dependencies: Readonly<Record<string, string>>
  /** Type packages the generated entry needs to typecheck. */
  devDependencies: Readonly<Record<string, string>>
  /** Import lines needed at the top of the generated entry file, beyond `adapters` itself. */
  imports: string[]
  /** Expression passed as `driver` to `new AsterFlow({ driver: ... })`. */
  driverExpression: string
  /** Statement placed before the exported chain, e.g. `const server = express()`. `null` when nothing is needed. */
  preamble: string | null
  /** Everything after `.listen` - arguments and callback - appended to the exported chain. */
  listenCall: string
  /** Binary used to run the bundled `dist/index.mjs` in the `start` script - `bun` needs Bun's globals, everything else runs under plain Node. */
  runCommand: 'bun' | 'node'
}
