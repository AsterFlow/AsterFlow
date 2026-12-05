import { existsSync } from 'fs'
import { cp, readFile, writeFile } from 'fs/promises'
import { glob } from 'glob'
import { dirname, join, relative } from 'path'
import ts from 'typescript'
import { entryNames, type PackageManifest } from '../utils'
import { DependencyRules } from './DependencyRules'

/** The `.d.ts` files of one built package. */
export class Declarations {
  constructor(private readonly directory: string, private readonly manifest: PackageManifest) {}

  /**
   * Makes the declarations usable by every module resolution mode: relative
   * specifiers get the extension Node16 requires, and a `.d.cts` is created for every entry.
   *
   * @throws When a relative specifier leads nowhere or a package is not declared in the manifest.
   */
  async finish(): Promise<void> {
    const rules = new DependencyRules(this.manifest)
    const problems: string[] = []

    for (const file of await glob('**/*.d.ts', { cwd: this.directory })) {
      const path = join(this.directory, file)
      const source = await readFile(path, 'utf-8')
      const { importedFiles, typeReferenceDirectives } = ts.preProcessFile(source, true, true)
      let output = source

      // From the end, so that the earlier positions stay valid.
      for (const { fileName, pos, end } of importedFiles.toSorted((a, b) => b.pos - a.pos)) {
        if (!fileName.startsWith('.')) {
          if (!rules.allowsType(fileName)) problems.push(rules.violation(file, fileName))
          // A project without the optional peer must still typecheck with `skipLibCheck: false`.
          else if (this.optional(fileName)) {
            const line = output.lastIndexOf('\n', pos) + 1
            output = `${output.slice(0, line)}// @ts-ignore -- optional peer dependency\n${output.slice(line)}`
          }
          continue
        }
        const resolved = this.resolve(dirname(path), fileName)
        if (!resolved) {
          problems.push(`${this.manifest.name}: ${file} imports "${fileName}", which is not in the package`)
          continue
        }
        const text = output.slice(pos, end + 1)
        output = output.slice(0, pos) + text.replace(fileName, resolved) + output.slice(end + 1)
      }
      for (const { fileName } of typeReferenceDirectives) {
        if (!rules.allowsType(fileName)) problems.push(rules.violation(file, fileName))
      }
      if (output !== source) await writeFile(path, output)
    }
    if (problems.length > 0) throw new Error(problems.sort().join('\n'))

    for (const name of entryNames(this.manifest)) {
      const file = join(this.directory, `${name}.d.ts`)
      if (existsSync(file)) await cp(file, join(this.directory, `${name}.d.cts`))
    }
  }

  /** @returns Whether `specifier` belongs to an optional peer dependency. */
  private optional(specifier: string): boolean {
    return this.manifest.peerDependenciesMeta?.[DependencyRules.packageOf(specifier)]?.optional === true
  }

  /** @returns The specifier with extension (`./a.js`, `./a/index.js`), or `undefined` when no declaration answers for it. */
  private resolve(from: string, specifier: string): string | undefined {
    const base = specifier.replace(/(\.d)?\.[jt]s$/, '').replace(/\/$/, '')
    const target = join(from, base)
    if (relative(this.directory, target).startsWith('..')) return undefined
    if (!/(^|\/)\.\.?$/.test(base) && existsSync(`${target}.d.ts`)) return `${base}.js`
    return existsSync(join(target, 'index.d.ts')) ? `${base}/index.js` : undefined
  }
}
