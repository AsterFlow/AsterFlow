import { EntryGenerator } from './appEntry'
import { EnvGenerator } from './EnvGenerator'
import { PackageGenerator } from './packageJson'
import { ProjectDocs } from './ProjectDocs'
import type { ProjectPlan } from './ProjectPlan'
import type { GeneratedFile } from '../types/catalog'
import type { PackageManager } from '../types/packageManager'

/** Joins every generator: what `init` writes besides the static templates. */
export class ProjectGenerator {
  readonly entry = new EntryGenerator()
  readonly env: EnvGenerator
  readonly docs = new ProjectDocs()
  readonly pkg = new PackageGenerator()

  constructor(env: EnvGenerator = new EnvGenerator()) {
    this.env = env
  }

  async files(name: string, plan: ProjectPlan, packageManager: PackageManager = 'bun'): Promise<GeneratedFile[]> {
    const vars = plan.envVars
    return [
      { path: 'package.json', content: await this.pkg.render(name, plan) },
      { path: 'src/index.ts', content: this.entry.render(plan) },
      ...plan.exampleFiles(),
      ...(vars.length > 0 ? [{ path: '.env.example', content: this.env.example(vars) }, { path: '.env', content: this.env.local(vars) }] : []),
      { path: 'README.md', content: this.docs.render(name, plan, packageManager) }
    ]
  }
}
