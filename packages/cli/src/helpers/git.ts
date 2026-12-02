import { execSync } from 'child_process'
import { rmSync } from 'fs'
import { join } from 'path'

const run = (command: string, cwd?: string): void => {
  execSync(command, { cwd, stdio: 'ignore' })
}

const ok = (command: string, cwd?: string): boolean => {
  try {
    run(command, cwd)
    return true
  } catch {
    return false
  }
}

/** Initializes a git repo at `root` with an initial commit. No-op (returns false) if git is missing or `root` is already inside a repo. */
export function tryGitInit(root: string): boolean {
  if (!ok('git --version') || ok('git rev-parse --is-inside-work-tree', root) || !ok('git init', root)) return false

  try {
    if (!ok('git config init.defaultBranch', root)) run('git checkout -b main', root)
    run('git add -A', root)
    run('git commit -m "Initial commit from create-asterflow-app"', root)
    return true
  } catch {
    // undo the half-finished `git init` (best-effort)
    try {
      rmSync(join(root, '.git'), { recursive: true, force: true })
    } catch {
      // ignore
    }
    return false
  }
}
