import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { LocalRegistry } from '../../../scripts/release/LocalRegistry'
import { Registry } from '../../../scripts/release/Registry'
import { Release, type ReleaseOptions, type ReleasePlan } from '../../../scripts/release/Release'
import { Workspace } from '../../../scripts/release/Workspace'
import { tempDir } from '../../helpers/temp-dir'

/** Core depends on everything, its plugin has it as a peer, and alphabetical order is not publishing order. */
const PACKAGES = {
  core: { name: 'asterflow', dependencies: { '@asterflow/plugin': 'workspace:*', '@asterflow/zz-request': 'workspace:*', reminist: '^2.0.0' } },
  'packages/plugin': { name: '@asterflow/plugin', peerDependencies: { asterflow: 'workspace:*' } },
  'packages/zz-request': { name: '@asterflow/zz-request' },
  'plugins/auth': { name: '@asterflow/auth', dependencies: { '@asterflow/cookie': 'workspace:*' }, peerDependencies: { asterflow: 'workspace:*' } },
  'plugins/cookie': { name: '@asterflow/cookie', peerDependencies: { asterflow: 'workspace:*' } }
}
const NAMES = Object.values(PACKAGES).map(({ name }) => name)
const ORDER = ['@asterflow/plugin', '@asterflow/zz-request', 'asterflow', '@asterflow/cookie', '@asterflow/auth']

let root = ''
let remote = ''
let registry: LocalRegistry
let logs: string[]

const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: root, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const versionOf = (path: string): string => JSON.parse(readFileSync(join(root, path, 'package.json'), 'utf-8')).version
const remoteTags = (): string[] => execFileSync('git', ['tag'], { cwd: remote, encoding: 'utf-8' }).split('\n').filter(Boolean)

/** Stands for build.ts: copies the manifests with the version of the plan. */
async function build({ version, packages }: ReleasePlan): Promise<void> {
  for (const { folder, manifest } of packages) {
    mkdirSync(join(root, 'publish', folder), { recursive: true })
    writeFileSync(join(root, 'publish', folder, 'package.json'), JSON.stringify({ ...manifest, version, dependencies: undefined, peerDependencies: undefined }))
  }
}

const release = (options: ReleaseOptions, overrides: { build?: typeof build } = {}): Release => new Release({
  workspace: new Workspace(root),
  registry: new Registry(registry.url),
  build,
  env: registry.env,
  log: (message) => { logs.push(message) },
  ...overrides
}, { git: true, ...options })

beforeEach(() => {
  root = join(tempDir('asterflow-release-'), 'repo')
  remote = `${root}-remote`
  logs = []
  for (const [path, manifest] of Object.entries(PACKAGES)) {
    mkdirSync(join(root, path), { recursive: true })
    writeFileSync(join(root, path, 'package.json'), `${JSON.stringify({ version: '2.2.0', ...manifest }, null, 2)}\n`)
  }
  writeFileSync(join(root, '.gitignore'), 'publish\n')
  execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', remote])
  git('init', '--quiet', '-b', 'main')
  git('config', 'user.name', 't')
  git('config', 'user.email', 't@example.test')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'tag.gpgsign', 'false')
  git('remote', 'add', 'origin', remote)
  git('add', '.')
  git('commit', '--quiet', '-m', 'start')

  registry = new LocalRegistry()
  registry.seed('reminist', '2.0.0')
  for (const name of NAMES) registry.seed(name, '2.2.0')
}, 60_000) // Ten git processes: the default 5 s is short on a busy machine, and Bun kills them.

afterEach(() => registry.close())

describe('a beta release', () => {
  test('goes to the next dist-tag, dependencies first, after being committed and tagged', async () => {
    const tagsWhenPublishing: string[][] = []
    const published = await release({ bump: 'premajor', preid: 'beta' }, {
      async build(plan) { await build(plan); tagsWhenPublishing.push(remoteTags()) }
    }).run()

    expect(published).toEqual(ORDER)
    expect(registry.published).toEqual(ORDER.map((name) => `${name}@3.0.0-beta.0`))
    for (const name of NAMES) expect(registry.tags(name)).toEqual({ latest: '2.2.0', next: '3.0.0-beta.0' })

    expect(tagsWhenPublishing).toEqual([[]])
    expect(remoteTags()).toEqual(NAMES.map((name) => `${name}@3.0.0-beta.0`).sort())
    expect(versionOf('core')).toBe('3.0.0-beta.0')
    expect(git('status', '--porcelain')).toBe('')
    expect(git('rev-parse', 'origin/main')).toBe(git('rev-parse', 'HEAD'))
  }, 60_000)

  test('a failure in the middle is resumed by a run that skips what is already published', async () => {
    registry.refused.add('asterflow')
    const first = release({ bump: 'premajor', preid: 'beta' }).run()
    await expect(first).rejects.toThrow(/asterflow@3\.0\.0-beta\.0 failed[\s\S]*Remaining: asterflow, @asterflow\/cookie, @asterflow\/auth/)
    expect(registry.published).toHaveLength(2)
    expect(remoteTags()).toHaveLength(NAMES.length)

    // Bumping again would abandon the half-published version.
    await expect(release({ bump: 'prerelease' }).run()).rejects.toThrow(/3\.0\.0-beta\.0 was tagged but not published for @asterflow\/auth, @asterflow\/cookie, asterflow/)

    registry.refused.clear()
    expect(await release({ bump: 'none' }).run()).toEqual(['asterflow', '@asterflow/cookie', '@asterflow/auth'])
    expect(logs.filter((line) => line.endsWith('already published, skipped'))).toHaveLength(2)
    expect(registry.published).toEqual(ORDER.map((name) => `${name}@3.0.0-beta.0`))
    expect(await release({ bump: 'none' }).run()).toEqual([])
  }, 60_000)

  test('a resumed release refuses source other than the tagged one', async () => {
    registry.refused.add('asterflow')
    await release({ bump: 'premajor' }).run().catch(() => {})
    writeFileSync(join(root, 'later.txt'), 'x')
    git('add', '.')
    git('commit', '--quiet', '-m', 'later')
    await expect(release({ bump: 'none' }).run()).rejects.toThrow('already points to another commit')
  }, 60_000)

  test('a version published behind a stale registry read is skipped', async () => {
    const stale = new Registry(registry.url)
    const read = stale.read.bind(stale)
    const run = (): Promise<string[]> => new Release({ workspace: new Workspace(root), registry: stale, build, env: registry.env }, { bump: 'none', git: false, package: 'cookie', tag: 'again' }).run()
    stale.has = async () => false
    expect((await read('@asterflow/cookie'))?.versions).toHaveProperty(['2.2.0'])
    expect(await run()).toEqual([])
  }, 60_000)
})

describe('a dry run', () => {
  test('packs every package and changes nothing', async () => {
    expect(await release({ bump: 'premajor', dryRun: true }).run()).toEqual(ORDER)
    expect(registry.published).toEqual([])
    expect(versionOf('core')).toBe('2.2.0')
    expect(git('status', '--porcelain')).toBe('')
    expect(remoteTags()).toEqual([])
  }, 60_000)
})

describe('nothing is published when', () => {
  const refuses = (options: ReleaseOptions, message: string | RegExp): Promise<void> =>
    (expect(release(options).run()).rejects.toThrow(message) as unknown as Promise<void>)

  afterEach(() => {
    expect(registry.published).toEqual([])
    expect(remoteTags()).toEqual([])
    expect(existsSync(join(root, 'publish'))).toBe(false)
  })

  test('an external dependency is missing at the required range', async () => {
    const path = join(root, 'core/package.json')
    writeFileSync(path, readFileSync(path, 'utf-8').replace('^2.0.0', '^2.1.0'))
    git('commit', '--quiet', '-am', 'range')
    await refuses({ bump: 'premajor' }, 'asterflow needs reminist@^2.1.0, which is not on the registry')
  })

  test('a package is not on the registry yet', async () => {
    cpSync(join(root, 'plugins/cookie'), join(root, 'plugins/csrf'), { recursive: true })
    const path = join(root, 'plugins/csrf/package.json')
    writeFileSync(path, readFileSync(path, 'utf-8').replace('@asterflow/cookie', '@asterflow/csrf'))
    git('add', '.')
    git('commit', '--quiet', '-m', 'csrf')
    await refuses({ bump: 'premajor' }, 'Not on the registry yet: @asterflow/csrf')
  })

  test('the packages are not in lockstep', async () => {
    const path = join(root, 'plugins/auth/package.json')
    writeFileSync(path, readFileSync(path, 'utf-8').replace('2.2.0', '3.0.0'))
    await refuses({ bump: 'none' }, /3\.0\.0: @asterflow\/auth/)
  })

  test('a built command still has the previous version', async () => {
    const path = join(root, 'plugins/cookie/package.json')
    writeFileSync(path, readFileSync(path, 'utf-8').replace('{', '{ "bin": { "cookie": "index.cjs" },'))
    git('commit', '--quiet', '-am', 'command')
    const stale = release({ bump: 'premajor' }, {
      async build(plan) {
        await build(plan)
        writeFileSync(join(root, 'publish/cookie/index.cjs'), 'console.log("2.2.0")')
      }
    })
    await expect(stale.run()).rejects.toThrow('index.cjs does not contain its version, 3.0.0-beta.0')
    expect(versionOf('core')).toBe('2.2.0')
    rmSync(join(root, 'publish'), { recursive: true })
  })

  test('there are local changes', async () => {
    writeFileSync(join(root, '.gitignore'), 'publish\nx\n')
    await refuses({ bump: 'premajor' }, 'Commit or discard the local changes')
  })

  test('"latest" would go back to an older version', async () => {
    registry.seed('@asterflow/plugin', '3.0.0')
    await refuses({ bump: 'patch' }, '"latest" is 3.0.0, higher than 2.2.1')
  })

  test('one package would be bumped alone', async () => {
    await refuses({ bump: 'minor', package: 'auth' }, 'Versions move together')
  })

  test('the package asked for is a development workspace', async () => {
    mkdirSync(join(root, 'dev/trace'), { recursive: true })
    writeFileSync(join(root, 'dev/trace/package.json'), JSON.stringify({ name: 'asterflow-trace', private: true }))
    await refuses({ bump: 'none', package: 'asterflow-trace' }, 'Package "asterflow-trace" not found')
    expect(new Workspace(root).packages.map(({ name }) => name)).toEqual(ORDER)
  })

  test('the packages depend on each other', async () => {
    const path = join(root, 'packages/zz-request/package.json')
    writeFileSync(path, JSON.stringify({ name: '@asterflow/zz-request', version: '2.2.0', dependencies: { asterflow: 'workspace:*' } }))
    expect(() => new Workspace(root)).toThrow('form a cycle')
  })
})
