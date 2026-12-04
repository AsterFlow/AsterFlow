import type { ProjectPlan } from './ProjectPlan'

/** End of the exported chain. */
const LISTEN_CALL = `listen({ port: Number(process.env.PORT ?? 3333) }, (err) => {
    if (err) {
      console.error(err)
      process.exit(1)
    }
    console.log(\`Server listening on http://localhost:\${process.env.PORT ?? 3333}\`)
  })`

/**
 * Generates `src/index.ts` from a `ProjectPlan` (resolved plugins + examples).
 *
 * Idiomatic form: a single chain
 * `new AsterFlow(...).use(a).use(b)....controller(x).listen(...)`. The core flattens the
 * Def into `WithExtension`/`WithRoutes`, so the chain does not blow the type
 * depth (guarded by test-d/cli-entry-depth.test-d.ts).
 */
export class EntryGenerator {
  // Explicit constructor: without it Bun's function coverage counts an implicit constructor that is never "called".
  constructor() {}

  /** Import of `src/lib/env.ts`, with the `env` binding only when a secret is read in the entry. */
  static envImport({ envVars }: ProjectPlan): string[] {
    if (envVars.length === 0) return []
    return [envVars.some((spec) => spec.secret) ? 'import { env } from \'./lib/env\'' : 'import \'./lib/env\'']
  }

  render(plan: ProjectPlan): string {
    const { adapter, ctx } = plan
    const controllers = ctx.fs ? [] : plan.examples
    const imports = [
      // First: it loads `.env` on Node, before any module reads `process.env`.
      ...EntryGenerator.envImport(plan),
      'import { AsterFlow } from \'asterflow\'',
      'import { adapters } from \'@asterflow/adapter\'',
      ...plan.plugins.map((spec) => spec.importLine()),
      ...new Set(plan.plugins.flatMap((spec) => spec.entryImports(ctx))),
      // Routes last: the plugins above install the chain methods (`.cors()`, `.jwt()`...).
      ...controllers.map((example) => `import { ${example.exportName} } from './examples/${example.exportName}'`),
      ...(ctx.fs ? ['import \'./routes.gen\''] : [])
    ]

    // Multi-line options already come with the body at 4 spaces and `})` at 2, aligned with the chain.
    const chain = [
      ...plan.plugins.map((spec) => spec.useCall(ctx)),
      ...controllers.map((example) => `controller(${example.exportName})`),
      LISTEN_CALL
    ]

    return `${imports.join('\n')}

export default new AsterFlow({ driver: adapters.${adapter.id} })
  .${chain.join('\n  .')}
`
  }
}
