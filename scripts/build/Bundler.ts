import * as esbuild from 'esbuild'
import { readFile, writeFile } from 'fs/promises'
import { join, resolve } from 'path'
import type { WorkspacePackage } from '../release/Workspace'
import { isCommandOnly, type PackageManifest } from '../utils'
import { DependencyRules } from './DependencyRules'

const OUTPUTS = { cjs: (name: string) => `cjs/${name}.cjs`, esm: (name: string) => `mjs/${name}.js` } as const

/** Bundles the source of one package into a single file per module format. */
export class Bundler {
  constructor(private readonly root: string) {}

  /**
   * @param entry - Package to bundle.
   * @param outdir - Receives `cjs/index.cjs` and, unless the package is only a command, `mjs/index.js`;
   * the same for every {@link subpaths} entry (`cjs/typebox.cjs`, `mjs/typebox.js`).
   * @param version - Version the code reads from its own `package.json`, when it differs from the source manifest.
   * @throws When the bundle contains source of another package or imports an undeclared one.
   */
  async bundle(entry: WorkspacePackage, outdir: string, version?: string): Promise<void> {
    const formats = isCommandOnly(entry.manifest) ? ['cjs'] as const : ['cjs', 'esm'] as const
    for (const [name, format] of ['index', ...Bundler.subpaths(entry.manifest)].flatMap((name) => formats.map((format) => [name, format] as const))) {
      const outfile = join(outdir, OUTPUTS[format](name))
      const { metafile } = await esbuild.build({
        absWorkingDir: this.root,
        entryPoints: [`${entry.path}/src/${name}.ts`],
        outfile,
        format,
        platform: 'node',
        target: 'node20',
        bundle: true,
        metafile: true,
        logLevel: 'warning',
        // `import.meta` is empty in the CJS bundle; the code that reads it has a fallback.
        logOverride: { 'empty-import-meta': 'silent' },
        plugins: [Bundler.externals, Bundler.manifest(resolve(this.root, entry.path, 'package.json'), version)]
      })
      Bundler.verify(entry, metafile)
      await writeFile(outfile, Bundler.restoreClassNames(await readFile(outfile, 'utf-8')))
    }
  }

  /**
   * Extra entries of `exports`: `"./typebox"` builds `src/typebox.ts`. An entry imports the
   * package by its own name (kept external), so it shares its state instead of bundling a copy.
   */
  static subpaths({ exports }: PackageManifest): string[] {
    if (typeof exports !== 'object' || exports === null) return []
    return Object.keys(exports).filter((key) => /^\.\/[\w-]+$/.test(key) && key !== './package.json').map((key) => key.slice(2))
  }

  /**
   * esbuild turns a class that uses its own name into `var Router = class _Router`, and
   * `_Router` is what users would read in errors and logs. (`keepNames` also fixes it, but
   * calls a helper for every closure created while serving a request.)
   *
   * @param code - Bundle.
   * @returns The bundle with the original names.
   */
  static restoreClassNames(code: string): string {
    for (const [, name] of code.matchAll(/^var (\w+) = class _\1 /gm)) {
      // The same word as a property or in a string is not the class: leave that one as it is.
      if (!new RegExp(`((?<!\\.\\.)\\.|[#'"\`])_${name}\\b`).test(code)) code = code.replace(new RegExp(`\\b_${name}\\b`, 'g'), name!)
    }
    return code
  }

  /** Every package stays external: `packages: 'external'` alone misses the names that tsconfig `paths` maps to source. */
  private static readonly externals: esbuild.Plugin = {
    name: 'externals',
    setup(build) {
      build.onResolve({ filter: /^[^./]/ }, ({ kind, path }) => kind === 'entry-point' ? undefined : { path, external: true })
    }
  }

  /** Gives an import of the package's own manifest the version being built: a release writes the source manifests only after the build. */
  private static manifest(file: string, version: string | undefined): esbuild.Plugin {
    return {
      name: 'manifest',
      setup(build) {
        build.onLoad({ filter: /[\\/]package\.json$/ }, async ({ path }) => {
          if (path !== file || version === undefined) return undefined
          return { contents: JSON.stringify({ ...JSON.parse(await readFile(path, 'utf-8')), version }), loader: 'json' }
        })
      }
    }
  }

  private static verify({ name, path, manifest }: WorkspacePackage, { inputs, outputs }: esbuild.Metafile): void {
    const rules = new DependencyRules(manifest)
    const foreign = Object.keys(inputs).filter((input) => !input.startsWith(`${path}/`))
    const undeclared = Object.values(outputs)
      .flatMap(({ imports }) => imports)
      .filter((imported) => imported.external && !rules.allowsImport(imported.path))

    const problems = [
      ...foreign.map((input) => `${name}: the bundle contains ${input}, which belongs to another package`),
      ...undeclared.map((imported) => rules.violation('the bundle', imported.path))
    ]
    if (problems.length > 0) throw new Error([...new Set(problems)].join('\n'))
  }
}
