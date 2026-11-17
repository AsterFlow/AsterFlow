import pkg from '../../package.json'

const REGISTRY_URL = 'https://registry.npmjs.org'
const FETCH_TIMEOUT_MS = 5000

const [CLI_MAJOR = 0, CLI_MINOR = 0] = pkg.version.split('.').map(Number)

interface PackageMeta {
  versions?: Record<string, unknown>
  'dist-tags'?: { latest?: string }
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
    // offline: quem chama cai no fallback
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
 * Falls back to the CLI's own version when the registry can't be reached, so scaffolding
 * still works offline - just without picking up any patch released since this CLI build.
 */
export async function resolveAsterflowVersion(packageName: string): Promise<string> {
  const versions = Object.keys((await fetchMeta(packageName))?.versions ?? {})

  let latestPatch = -1
  for (const version of versions) {
    const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)
    if (!match) continue // skip prereleases/build metadata - never scaffold onto those
    const [, majorStr, minorStr, patchStr] = match
    if (Number(majorStr) !== CLI_MAJOR || Number(minorStr) !== CLI_MINOR) continue
    latestPatch = Math.max(latestPatch, Number(patchStr))
  }

  return `^${latestPatch >= 0 ? `${CLI_MAJOR}.${CLI_MINOR}.${latestPatch}` : pkg.version}`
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
