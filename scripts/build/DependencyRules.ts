import { builtinModules } from 'module'
import { RUNTIME_FIELDS, type PackageManifest } from '../utils'

const BUILTINS = new Set(builtinModules)

/** Decides which packages the published files of a package may name. */
export class DependencyRules {
  private readonly declared: ReadonlySet<string>

  constructor(private readonly manifest: PackageManifest) {
    this.declared = new Set([manifest.name, ...RUNTIME_FIELDS.flatMap((field) => Object.keys(manifest[field] ?? {}))])
  }

  /** `@scope/name/sub` -> `@scope/name`. */
  static packageOf(specifier: string): string {
    return specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/')
  }

  /** @returns Whether a consumer that installed only this package can load `specifier`. */
  allowsImport(specifier: string): boolean {
    return DependencyRules.isBuiltin(specifier) || this.declared.has(DependencyRules.packageOf(specifier))
  }

  /** Same as {@link allowsImport}, for declaration files: `@types/x` also satisfies `x`. */
  allowsType(specifier: string): boolean {
    if (specifier === 'bun' || specifier.startsWith('bun:')) return this.declaresTypes('bun') || this.declared.has('bun-types')
    const name = DependencyRules.packageOf(specifier)
    return this.allowsImport(specifier) || this.declaresTypes(name)
  }

  /** @returns The error for a package named by `file` that the manifest does not declare. */
  violation(file: string, specifier: string): string {
    return `${this.manifest.name}: ${file} uses "${specifier}", which is not in dependencies or peerDependencies`
  }

  private declaresTypes(name: string): boolean {
    return this.declared.has(`@types/${name.replace(/^@/, '').replace('/', '__')}`)
  }

  private static isBuiltin(specifier: string): boolean {
    return specifier === 'bun' || /^(node|bun):/.test(specifier) || BUILTINS.has(specifier)
  }
}
