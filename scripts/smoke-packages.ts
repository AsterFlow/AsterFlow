/**
 * Rehearses a release and uses the result like a newcomer would:
 *
 * 1. publishes `publish/*` with the real release code to a registry in memory,
 *    with a failure in the middle and a second run that resumes it;
 * 2. installs every package with plain `npm install` in an empty project;
 * 3. runs the HTTP contract on Node (and Bun), typechecks an app and runs the CLI.
 *
 * Usage: `bun run build && bun run scripts/smoke-packages.ts [--with <dir>]...`
 * `--with` also publishes another built package there (`--with ../Reminist`), to
 * test against a dependency version that npm does not have yet.
 */
import { execFileSync } from 'child_process'
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { parseArgs } from 'util'
import { LocalRegistry } from './release/LocalRegistry'
import { Registry } from './release/Registry'
import { Release } from './release/Release'
import { Workspace } from './release/Workspace'
import { isCommandOnly, readManifest, repoRoot } from './utils'

const { values } = parseArgs({ options: { with: { type: 'string', multiple: true, default: [] } } })

const workspace = new Workspace()
const registry = new LocalRegistry('https://registry.npmjs.org')
for (const pkg of workspace.packages) registry.shadowed.add(pkg.name)
const project = mkdtempSync(join(tmpdir(), 'asterflow-smoke-'))
const env = { ...process.env, NODE_ENV: 'production', ...registry.env, npm_config_audit: 'false', npm_config_fund: 'false' }

const run = (command: string, args: string[], cwd = project): Promise<string> => new Promise((done, fail) => {
  const child = Bun.spawn([command, ...args], { cwd, env, stdout: 'pipe', stderr: 'pipe' })
  void Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]).then(([out, err, code]) =>
    code === 0 ? done(out) : fail(new Error(`${command} ${args.join(' ')} exited with ${code}\n${out}${err}`)))
})

/** Publishes the workspace with a failure in the middle, then resumes. */
async function rehearse(): Promise<void> {
  const publish = (): Promise<string[]> => new Release(
    { workspace, registry: new Registry(registry.url), env: registry.env, build: async () => {} },
    { bump: 'none', git: false, allowNew: true }
  ).run()

  const middle = workspace.packages[Math.floor(workspace.packages.length / 2)]!.name
  registry.refused.add(middle)
  const failure = await publish().then(() => undefined, (error: Error) => error.message)
  if (!failure?.includes(`Remaining: ${middle}`)) throw new Error(`The release should have stopped at ${middle}: ${failure ?? 'it did not fail'}`)
  const before = registry.published.length

  registry.refused.clear()
  const resumed = await publish()
  const expected = workspace.packages.map(({ name }) => `${name}@${workspace.version}`)
  const published = registry.published.slice(-expected.length)
  if (published.join() !== expected.join()) throw new Error(`Published ${published.join(', ')}, expected ${expected.join(', ')}`)
  console.log(`release ok: stopped at ${middle} after ${before - values.with.length} packages, resumed with the other ${resumed.length}`)
}

try {
  for (const directory of values.with) {
    const path = resolve(directory)
    await run('npm', ['publish', '--tag', 'smoke', '--ignore-scripts'], path)
    console.log(`added ${readManifest(path).name}@${readManifest(path).version}`)
  }
  await rehearse()

  const libraries = workspace.packages.filter(({ manifest }) => !isCommandOnly(manifest)).map(({ name }) => name)
  writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'smoke', private: true, type: 'module' }))
  const { devDependencies } = readManifest(join(repoRoot, 'benchmark'))
  await run('npm', ['install', ...workspace.packages.map(({ name }) => `${name}@${workspace.version}`), 'zod', 'express', 'fastify', `typescript@${devDependencies!.typescript}`, '@types/node'])
  console.log(`install ok: ${workspace.packages.length} packages with npm ${(await run('npm', ['--version'])).trim()}`)

  for (const file of ['contract.mjs', 'types.ts']) cpSync(join(repoRoot, 'scripts/smoke', file), join(project, file))
  for (const runtime of ['node', 'bun']) process.stdout.write(await run(runtime, ['contract.mjs', JSON.stringify(libraries)]))

  for (const [module, resolution] of [['nodenext', 'nodenext'], ['esnext', 'bundler']] as const) {
    await run('npx', ['tsc', '--noEmit', '--strict', '--skipLibCheck', '--target', 'es2023', '--module', module, '--moduleResolution', resolution, 'types.ts'])
    console.log(`types ok: moduleResolution ${resolution}`)
  }

  const version = execFileSync(join(project, 'node_modules/.bin/asterflow'), ['--version'], { encoding: 'utf-8' }).trim()
  if (version !== workspace.version) throw new Error(`asterflow --version printed "${version}", expected ${workspace.version}`)
  console.log(`cli ok: asterflow ${version}`)
} finally {
  await registry.close()
  rmSync(project, { recursive: true, force: true })
}
