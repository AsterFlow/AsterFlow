import { maxSatisfying } from 'semver'

interface Packument {
  versions: Record<string, unknown>
  'dist-tags': Record<string, string>
}

/** Read-only client of an npm registry. */
export class Registry {
  constructor(readonly url = 'https://registry.npmjs.org') {}

  /** @returns The package document, or `undefined` when the package does not exist. */
  async read(name: string): Promise<Packument | undefined> {
    const response = await fetch(`${this.url.replace(/\/$/, '')}/${name.replace('/', '%2f')}`, {
      headers: { accept: 'application/vnd.npm.install-v1+json', 'cache-control': 'no-cache' }
    })
    if (response.status === 404) return undefined
    if (!response.ok) throw new Error(`${this.url} answered ${response.status} for ${name}`)
    return await response.json() as Packument
  }

  async has(name: string, version: string): Promise<boolean> {
    return version in ((await this.read(name))?.versions ?? {})
  }

  /** @returns The version npm would install for `range`, or `undefined` when none is published. */
  async resolve(name: string, range: string): Promise<string | undefined> {
    return maxSatisfying(Object.keys((await this.read(name))?.versions ?? {}), range) ?? undefined
  }
}
