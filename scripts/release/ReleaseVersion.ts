import { gt, inc, parse, type SemVer } from 'semver'

export const BUMPS = ['none', 'patch', 'minor', 'major', 'prepatch', 'preminor', 'premajor', 'prerelease'] as const
export const PRERELEASE_IDS = ['beta', 'rc'] as const

/** Version part to increment; `none` publishes the version the manifests already have. */
export type Bump = typeof BUMPS[number]
export type PrereleaseId = typeof PRERELEASE_IDS[number]

/** Version and dist-tag rules of a release, described in VERSIONING.md. */
export class ReleaseVersion {
  /**
   * @param current - Version in the manifests.
   * @param bump - Part to increment.
   * @param preid - Channel of a prerelease bump. `prerelease` keeps the current channel when it is omitted.
   * @returns The version to publish.
   * @throws When the result would not be higher than `current`, or the bump does not fit it.
   */
  static next(current: string, bump: Bump, preid?: PrereleaseId): string {
    const { prerelease } = ReleaseVersion.parse(current)
    if (bump === 'none') return current
    if (bump === 'prerelease' && prerelease.length === 0) {
      throw new Error(`${current} is not a prerelease: start one with premajor, preminor or prepatch.`)
    }

    const channel = preid ?? (bump === 'prerelease' ? String(prerelease[0]) : 'beta')
    const next = bump.startsWith('pre') ? inc(current, bump, channel) : inc(current, bump)
    if (!next || !gt(next, current)) throw new Error(`--bump ${bump} would go from ${current} to ${next}, which is not higher.`)
    return next
  }

  /**
   * The npm dist-tag of a version: `latest` for a final version, `next` for a beta or an rc.
   *
   * @param version - Version to publish.
   * @param requested - Explicit tag, for example `previous` for a fix of an old major.
   * @throws When a prerelease would be published as `latest`.
   */
  static distTag(version: string, requested?: string): string {
    const isFinal = ReleaseVersion.parse(version).prerelease.length === 0
    if (!isFinal && requested === 'latest') throw new Error(`${version} is a prerelease and cannot be published as "latest".`)
    return requested ?? (isFinal ? 'latest' : 'next')
  }

  private static parse(version: string): SemVer {
    const parsed = parse(version)
    if (!parsed) throw new Error(`"${version}" is not a valid SemVer version.`)
    return parsed
  }
}
