import { execFile } from 'child_process'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { gt } from 'semver'
import { promisify } from 'util'
import { isInternal, readManifest, RUNTIME_FIELDS } from '../utils'
import { Registry } from './Registry'
import { ReleaseGit } from './ReleaseGit'
import { ReleaseVersion, type Bump, type PrereleaseId } from './ReleaseVersion'
import { Workspace, type WorkspacePackage } from './Workspace'

const execFileAsync = promisify(execFile)

export interface ReleaseOptions {
  bump: Bump
  preid?: PrereleaseId
  /** Publish only this package, at the version it already has. */
  package?: string
  /** Dist-tag override. */
  tag?: string
  /** Check, build and pack everything, but write nothing to the registry, git or the manifests. */
  dryRun?: boolean
  /** Commit, tag and push the version before publishing. */
  git?: boolean
  /** Accept packages that are not on the registry yet (only a token can publish them, not OIDC). */
  allowNew?: boolean
}

export interface ReleasePlan {
  current: string
  version: string
  tag: string
  /** Packages in publishing order: dependencies first. */
  packages: WorkspacePackage[]
}

export interface ReleaseContext {
  workspace: Workspace
  registry: Registry
  /** Builds `publish/` with `version` in every manifest. */
  build(plan: ReleasePlan): Promise<void>
  /** Extra environment of `npm publish`. */
  env?: NodeJS.ProcessEnv
  log?(message: string): void
}

/**
 * Publishes the workspace. The version is committed and tagged before the first
 * package goes out, and a package whose version is already on the registry is
 * skipped, so a release that stopped halfway continues with `--bump none`.
 */
export class Release {
  private readonly git: ReleaseGit

  constructor(private readonly context: ReleaseContext, private readonly options: ReleaseOptions) {
    this.git = new ReleaseGit(context.workspace.root)
  }

  /** Runs the release. @returns The packages published by this run. */
  async run(): Promise<string[]> {
    const plan = this.plan()
    this.log(`${plan.current} -> ${plan.version}, dist-tag "${plan.tag}", ${plan.packages.length} package(s)${this.options.dryRun ? ' (dry run)' : ''}`)

    const problems = await this.problems(plan)
    if (problems.length > 0) throw new Error(`Nothing was published:\n- ${problems.join('\n- ')}`)

    await this.context.build(plan)
    this.assertBuilt(plan)
    if (!this.options.dryRun) this.record(plan)
    return this.publish(plan)
  }

  /** @returns What the options resolve to, without touching anything. */
  plan(): ReleasePlan {
    const { workspace } = this.context
    const { bump, preid, tag } = this.options
    if (this.options.package && bump !== 'none') {
      throw new Error('--package publishes one package at the current version; use it with --bump none. Versions move together (VERSIONING.md).')
    }
    const current = workspace.version
    const version = ReleaseVersion.next(current, bump, preid)
    return {
      current,
      version,
      tag: ReleaseVersion.distTag(version, tag),
      packages: this.options.package ? [workspace.find(this.options.package)] : workspace.packages
    }
  }

  /** @returns Every reason not to start, read from the registry and from git. */
  async problems(plan: ReleasePlan): Promise<string[]> {
    return [...await this.registryProblems(plan), ...await this.externalProblems(plan), ...this.gitProblems(plan)]
  }

  private async registryProblems({ current, version, tag, packages }: ReleasePlan): Promise<string[]> {
    const problems: string[] = []
    const missing: string[] = []
    const unfinished: string[] = []

    await Promise.all(packages.map(async ({ name }) => {
      const document = await this.context.registry.read(name)
      if (!document) missing.push(name)
      const latest = document?.['dist-tags'].latest
      if (tag === 'latest' && latest && gt(latest, version)) {
        problems.push(`${name}: "latest" is ${latest}, higher than ${version}. Pass another --tag.`)
      }
      const started = this.options.bump !== 'none' && this.options.git && this.git.commitOf(ReleaseGit.tag(name, current))
      if (started && !(document && current in document.versions)) unfinished.push(name)
    }))

    if (missing.length > 0 && !this.options.allowNew) {
      problems.push(`Not on the registry yet: ${missing.sort().join(', ')}. Trusted publishing cannot create a package: follow "First publication" in docs/releasing.md.`)
    }
    if (unfinished.length > 0) {
      problems.push(`${current} was tagged but not published for ${unfinished.sort().join(', ')}. Finish it with --bump none.`)
    }
    return problems
  }

  /** A version of an external dependency that npm cannot resolve would make every install fail. */
  private async externalProblems({ packages }: ReleasePlan): Promise<string[]> {
    const ranges = new Map<string, string>()
    for (const { name, manifest } of packages) {
      for (const field of RUNTIME_FIELDS) {
        for (const [dependency, range] of Object.entries(manifest[field] ?? {})) {
          if (!isInternal(dependency)) ranges.set(`${dependency}@${range}`, name)
        }
      }
    }
    const checked = await Promise.all([...ranges].map(async ([spec, dependent]) => {
      const separator = spec.indexOf('@', 1)
      const found = await this.context.registry.resolve(spec.slice(0, separator), spec.slice(separator + 1))
      return found ? [] : [`${dependent} needs ${spec}, which is not on the registry. Publish it first.`]
    }))
    return checked.flat().sort()
  }

  private gitProblems({ version, packages }: ReleasePlan): string[] {
    if (!this.options.git || this.options.dryRun) return []
    const problems: string[] = []
    const { head, pending, branch } = this.git
    if (pending !== '') problems.push(`Commit or discard the local changes first:\n${pending}`)
    if (!branch && this.options.bump !== 'none') problems.push('A version bump needs a branch; HEAD is detached.')

    const elsewhere = packages
      .map(({ name }) => ReleaseGit.tag(name, version))
      .find((tag) => ![undefined, head].includes(this.git.commitOf(tag)))
    if (elsewhere) problems.push(`${elsewhere} already points to another commit. Run this from that tag (git checkout ${elsewhere}), so every package comes from the same source.`)
    return problems
  }

  private assertBuilt({ version, packages }: ReleasePlan): void {
    for (const { name, folder } of packages) {
      const directory = this.output(folder)
      if (!existsSync(join(directory, 'package.json'))) throw new Error(`${name} was not built: ${directory} does not exist.`)
      const built = readManifest(directory)
      if (built.name !== name || built.version !== version) throw new Error(`${directory} holds ${built.name}@${built.version}, expected ${name}@${version}.`)
      // A command prints its version and derives the ranges it writes from it.
      for (const file of Object.values(built.bin ?? {})) {
        if (!readFileSync(join(directory, file), 'utf-8').includes(JSON.stringify(version))) throw new Error(`${join(directory, file)} does not contain its version, ${version}.`)
      }
    }
  }

  /** Writes, commits and tags the version, so the repository never lags behind the registry. */
  private record({ current, version, packages }: ReleasePlan): void {
    const { workspace } = this.context
    if (version !== current) workspace.setVersion(version)
    if (!this.options.git) return

    if (version !== current) {
      this.git.commit(`Release ${version}`, workspace.packages.map(({ path }) => `${path}/package.json`))
    }
    const tags = packages.map(({ name }) => ReleaseGit.tag(name, version)).filter((tag) => !this.git.commitOf(tag))
    if (version !== current || tags.length > 0) this.git.tagAndPush(tags)
    this.log(`Committed and tagged ${version}`)
  }

  private async publish({ version, tag, packages }: ReleasePlan): Promise<string[]> {
    const published: string[] = []
    for (const [index, { name, folder }] of packages.entries()) {
      const position = `[${index + 1}/${packages.length}] ${name}@${version}`
      if (await this.context.registry.has(name, version)) {
        this.log(`${position} is already published, skipped`)
        continue
      }
      try {
        await this.npmPublish(folder, tag)
      } catch (error) {
        // The read above can be served by a stale cache; npm itself knows better.
        const detail = (error as { stderr?: string }).stderr ?? String(error)
        if (/previously published versions?/i.test(detail)) {
          this.log(`${position} is already published, skipped`)
          continue
        }
        const remaining = packages.slice(index).map((entry) => entry.name)
        throw new Error([
          `${position} failed:\n${detail.trim()}`,
          `Published by this run: ${published.join(', ') || 'none'}`,
          `Remaining: ${remaining.join(', ')}`,
          'What was published is usable, because dependencies go first. Fix the cause and run again with --bump none.'
        ].join('\n'), { cause: error })
      }
      published.push(name)
      this.log(`${position} ${this.options.dryRun ? 'packed' : 'published'}`)
    }
    return published
  }

  private async npmPublish(folder: string, tag: string): Promise<void> {
    const args = ['publish', '--access', 'public', '--tag', tag, '--registry', this.context.registry.url]
    if (this.options.dryRun) args.push('--dry-run')
    // Provenance needs the OIDC token of GitHub Actions and the public npm registry.
    else if (
      process.env.GITHUB_ACTIONS === 'true' &&
      Boolean(process.env.ACTIONS_ID_TOKEN_REQUEST_URL) &&
      new URL(this.context.registry.url).hostname === 'registry.npmjs.org'
    ) args.push('--provenance')
    await execFileAsync('npm', args, { cwd: this.output(folder), env: { ...process.env, ...this.context.env } })
  }

  private output(folder: string): string {
    return join(this.context.workspace.root, 'publish', folder)
  }

  private log(message: string): void {
    this.context.log?.(message)
  }
}
