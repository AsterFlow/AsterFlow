import { execFileSync } from 'child_process'

/** Commit, tags and push of a release. Tags are `<package>@<version>`, one per package. */
export class ReleaseGit {
  constructor(readonly root: string) {}

  static tag(name: string, version: string): string {
    return `${name}@${version}`
  }

  /** @returns Tracked files with uncommitted changes. */
  get pending(): string {
    return this.run('status', '--porcelain', '--untracked-files=no')
  }

  /** @returns The checked out branch, or an empty string on a detached HEAD. */
  get branch(): string {
    return this.run('branch', '--show-current')
  }

  get head(): string {
    return this.run('rev-parse', 'HEAD')
  }

  /** @returns The commit a tag points to, or `undefined` when the tag does not exist. */
  commitOf(tag: string): string | undefined {
    return this.run('tag', '--list', tag) === '' ? undefined : this.run('rev-list', '-n', '1', tag)
  }

  commit(message: string, files: readonly string[]): void {
    this.run('commit', '--quiet', '-m', message, '--', ...files)
  }

  /** Creates the tags at HEAD and pushes them, with the branch when there is one, all or nothing. */
  tagAndPush(tags: readonly string[]): void {
    for (const tag of tags) this.run('tag', tag)
    const { branch } = this
    const refs = [...(branch ? [`HEAD:refs/heads/${branch}`] : []), ...tags.map((tag) => `refs/tags/${tag}`)]
    try {
      if (refs.length > 0) this.run('push', '--atomic', 'origin', ...refs)
    } catch (error) {
      // Tags that never left this machine would make the next run believe the release was recorded.
      if (tags.length > 0) this.run('tag', '--delete', ...tags)
      throw error
    }
  }

  private run(...args: string[]): string {
    return execFileSync('git', args, { cwd: this.root, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  }
}
