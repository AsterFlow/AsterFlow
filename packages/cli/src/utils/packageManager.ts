import { existsSync } from 'fs'
import { delimiter, join } from 'path'
import type { PackageManager } from '../types/packageManager'

const LOCKFILES: Record<string, PackageManager> = {
  'bun.lock': 'bun',
  'bun.lockb': 'bun',
  'pnpm-lock.yaml': 'pnpm',
  'yarn.lock': 'yarn',
  'package-lock.json': 'npm'
}

/** Whether a `bun` executable is on the PATH. */
export function isBunAvailable(): boolean {
  return (process.env.PATH ?? '').split(delimiter).some((directory) => ['bun', 'bun.exe', 'bun.cmd'].some((file) => directory !== '' && existsSync(join(directory, file))))
}

/** Package manager that started the CLI (`npx`, `pnpm dlx`, `bunx`...), from the user agent each one sets. */
function runningPackageManager(): PackageManager | undefined {
  return /^(npm|pnpm|yarn|bun)\//.exec(process.env.npm_config_user_agent ?? '')?.[1] as PackageManager | undefined
}

/** Package manager of `cwd`: its lockfile, then the one that started the CLI, then Bun if it is installed, else npm. */
export function detectPackageManager(cwd: string): PackageManager {
  for (const [lockfile, manager] of Object.entries(LOCKFILES)) {
    if (existsSync(join(cwd, lockfile))) return manager
  }
  return runningPackageManager() ?? (isBunAvailable() ? 'bun' : 'npm')
}

/** `explicit` (e.g. from `--use-npm`/`--use-pnpm`/`--use-yarn`/`--use-bun`) wins over the detection. */
export function resolvePackageManager(explicit: PackageManager | undefined, cwd: string): PackageManager {
  return explicit ?? detectPackageManager(cwd)
}

/** Installs what `package.json` declares. The CLI never installs by bare name: that would resolve `latest` and rewrite the ranges it just wrote. */
export function installCommand(manager: PackageManager): string {
  return manager === 'yarn' ? 'yarn' : `${manager} install`
}

/** Runs a script of `package.json`. */
export function scriptCommand(manager: PackageManager, script: string): string {
  return manager === 'yarn' ? `yarn ${script}` : `${manager} run ${script}`
}
