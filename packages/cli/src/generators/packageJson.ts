import { resolveAsterflowVersion, resolveLatestVersion } from '../helpers/npmVersion'
import { ProjectPlan } from './ProjectPlan'

/** Scripts that keep the route manifest of `@asterflow/fs` fresh. */
export const FS_SCRIPTS = { predev: 'asterflow generate', prebuild: 'asterflow generate' } as const

/** Files written by `asterflow generate`, which git ignores. */
export const FS_GENERATED = ['src/routes.gen.ts', 'src/routes.types.gen.ts'] as const

/** `package.json` of a `ProjectPlan` (resolved dependencies included). */
export class PackageGenerator {
  // Explicit constructor: without it Bun's function coverage counts an implicit constructor that is never "called".
  constructor() {}

  async render(name: string, plan: ProjectPlan): Promise<string> {
    const { adapter, plugins, usesFs } = plan
    const asterflowPackages = [
      'asterflow',
      '@asterflow/adapter',
      // Route files import `Method` from `@asterflow/router`. Undeclared, the bundler would inline a
      // second copy of the class and plugins that extend the real one would stop working.
      ...usesFs || plan.examples.length > 0 ? ['@asterflow/router'] : [],
      ...plugins.map((plugin) => plugin.packageName)
    ]
    const [cliVersion, tsdownVersion, ...versions] = await Promise.all([
      usesFs ? resolveAsterflowVersion('@asterflow/cli') : undefined,
      resolveLatestVersion('tsdown', '0.23.0'),
      ...asterflowPackages.map((packageName) => resolveAsterflowVersion(packageName))
    ])

    const onNode = adapter.runCommand === 'node'
    const pkg = {
      name,
      version: '0.1.0',
      type: 'module',
      private: true,
      // `process.loadEnvFile`, used by src/lib/env.ts, exists since Node 20.12.
      ...onNode && { engines: { node: '>=20.12.0' } },
      scripts: {
        ...usesFs && { predev: FS_SCRIPTS.predev },
        // Node cannot run the sources (extensionless imports), and Bun may not be installed.
        dev: onNode ? 'tsx watch src/index.ts' : 'bun run src/index.ts',
        ...usesFs && { prebuild: FS_SCRIPTS.prebuild },
        build: 'tsdown',
        typecheck: 'tsc --noEmit',
        start: `${adapter.runCommand} dist/index.mjs`
      },
      dependencies: PackageGenerator.#sorted({
        ...Object.fromEntries(asterflowPackages.map((packageName, index) => [packageName, versions[index]!])),
        ...adapter.dependencies,
        zod: ProjectPlan.EXTERNAL_VERSIONS.zod!
      }),
      devDependencies: PackageGenerator.#sorted({
        typescript: '^5.8.3',
        '@types/bun': 'latest',
        '@types/node': 'latest',
        tsdown: tsdownVersion,
        ...onNode && { tsx: '^4.20.0' },
        ...adapter.devDependencies,
        ...cliVersion !== undefined && { '@asterflow/cli': cliVersion }
      })
    }

    return `${JSON.stringify(pkg, null, 2)}\n`
  }

  static #sorted(dependencies: Record<string, string>): Record<string, string> {
    return Object.fromEntries(Object.entries(dependencies).sort(([a], [b]) => a.localeCompare(b)))
  }
}
