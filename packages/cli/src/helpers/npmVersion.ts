import pkg from '../../package.json'
import type { PackageMeta } from '../types/helpers'

const REGISTRY_URL = 'https://registry.npmjs.org'
const FETCH_TIMEOUT_MS = 5000

/** Version of this CLI, which every AsterFlow package shares. */
export const CLI_VERSION: string = pkg.version

const [CLI_MAJOR = 0, CLI_MINOR = 0] = CLI_VERSION.split('.').map(Number)

/**
 * Major version a dependency range asks for, when it is another than the one of this CLI.
 * `undefined` for the same major and for what has no version to compare (`latest`, `workspace:*`, a path).
 */
export function otherMajor(range: string): number | undefined {
  const majors = range.split('||').map((part) => /^\s*[\^~=v]*(\d+)(?![^.\sx*-])/.exec(part)?.[1])
  if (majors.includes(undefined) || majors.includes(String(CLI_MAJOR))) return undefined
  return Number(majors[0])
}

/** Abbreviated metadata (what npm/corepack request internally) - dist-tags/versions only, no readme. `undefined` when offline or on any registry error. */
async function fetchMeta(packageName: string): Promise<PackageMeta | undefined> {
  try {
    const response = await fetch(`${REGISTRY_URL}/${encodeURIComponent(packageName)}`, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { Accept: 'application/vnd.npm.install-v1+json' }
    })
    if (response.ok) return JSON.parse(await response.text())
  } catch {
    // offline: the caller falls back
  }
}

/**
 * Resolves the safest install range for an AsterFlow-ecosystem package: the latest
 * published patch within this CLI's own major.minor line, e.g. `^2.0.4` when the CLI
 * itself is `2.0.1`. Every asterflow package moves in lockstep (see VERSIONING.md) and
 * only the patch digit (Z) is guaranteed to carry zero API/type surface impact - a
 * minor bump can break types, a major can break runtime - so floating past the CLI's
 * own X.Y would risk reintroducing the exact cross-package mismatch (e.g. scaffolding
 * `asterflow@0.0.5` next to `@asterflow/fs@1.0.7`) this resolver exists to prevent.
 * Falls back to the CLI's own version when that line has no stable release yet (a prerelease
 * CLI gives `^3.0.0-beta.0`, whatever `latest` points to) or the registry can't be reached.
 */
export async function resolveAsterflowVersion(packageName: string): Promise<string> {
  const versions = Object.keys((await fetchMeta(packageName))?.versions ?? {})

  let latestPatch = -1
  for (const version of versions) {
    const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)
    if (!match) continue // skip prereleases and build metadata
    const [, majorStr, minorStr, patchStr] = match
    if (Number(majorStr) !== CLI_MAJOR || Number(minorStr) !== CLI_MINOR) continue
    latestPatch = Math.max(latestPatch, Number(patchStr))
  }

  return `^${latestPatch >= 0 ? `${CLI_MAJOR}.${CLI_MINOR}.${latestPatch}` : CLI_VERSION}`
}

/**
 * Resolves the `^latest` install range for a regular (non-AsterFlow-ecosystem)
 * npm package, e.g. `tsdown`. Unlike `resolveAsterflowVersion`, this isn't
 * pinned to the CLI's own major.minor - it just reads the registry's `latest`
 * dist-tag. Falls back to `fallbackVersion` when the registry can't be reached.
 */
export async function resolveLatestVersion(packageName: string, fallbackVersion: string): Promise<string> {
  return `^${(await fetchMeta(packageName))?.['dist-tags']?.latest || fallbackVersion}`
}
