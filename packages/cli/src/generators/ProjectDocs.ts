import { scriptCommand } from '../utils/packageManager'
import type { ProjectPlan } from './ProjectPlan'
import type { PackageManager } from '../types/packageManager'

/** README of the generated project: plugins, environment variables and example routes. */
export class ProjectDocs {
  // Explicit constructor: without it Bun's function coverage counts an implicit constructor that is never "called".
  constructor() {}

  /** @param packageManager - The commands of the README are written for it. */
  render(name: string, plan: ProjectPlan, packageManager: PackageManager = 'bun'): string {
    const onNode = plan.adapter.runCommand === 'node'
    const commands = [
      ['dev', onNode ? 'development on Node.js, restarts on changes' : 'development (Bun runs the TypeScript sources)'],
      ['build', 'bundle to dist/'],
      ['start', `run the bundle with ${onNode ? 'Node.js' : 'Bun'}`],
      ['typecheck', 'check the types']
    ].map(([script, purpose]) => `${scriptCommand(packageManager, script!).padEnd(18)} # ${purpose}`)
    const sections = [`# ${name}\n\nAsterFlow app (${plan.adapter.label}).\n\n\`\`\`sh\n${commands.join('\n')}\n\`\`\``]

    if (plan.plugins.length > 0) {
      sections.push(['## Plugins', '', ...plan.plugins.flatMap((spec) => [
        `- **${spec.packageName}** - ${spec.description}`,
        ...[spec.usageNote, ...spec.notes].map((note) => `  - ${note}`)
      ])].join('\n'))
    }

    const vars = plan.envVars
    if (vars.length > 0) {
      sections.push(['## Environment', '',
        '`.env` holds random development secrets and is git-ignored; `.env.example` documents the variables. Never commit real secrets.', '',
        onNode
          ? '`src/lib/env.ts` loads `.env` on Node (20.12 or later); Bun loads it by itself. The file is optional: a deployment can set real environment variables instead.'
          : 'Bun loads `.env` automatically (`dev` and `start`).',
        'Secrets are read with `env.require(...)`, which stops the startup when one is missing or still has the placeholder of `.env.example`.', '',
        '| Variable | Secret | Description |', '| --- | --- | --- |',
        ...vars.map((spec) => `| \`${spec.name}\` | ${spec.secret ? 'yes' : 'no'} | ${spec.description} |`)
      ].join('\n'))
    }

    if (plan.examples.length > 0) {
      sections.push(['## Example routes', '',
        plan.usesFs
          ? 'Files under `src/routes/`, one `<path>/index.ts` per route (e.g. `src/routes/upload/index.ts` for `/upload`). Run `asterflow generate` after adding or removing one (`dev`/`build` do it for you).'
          : 'Files under `src/examples/`, registered in `src/index.ts` with `.controller(...)`.', '',
        '| Method | Path | File | What it shows |', '| --- | --- | --- | --- |',
        ...plan.examples.map((example) => `| ${example.method} | \`${example.urlPath}\` | \`${example.file(plan.ctx)}\` | ${example.summary} |`)
      ].join('\n'))
    }

    return `${sections.join('\n\n')}\n`
  }
}
