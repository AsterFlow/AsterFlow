import { execFile } from 'child_process'
import { promisify } from 'util'
import yargs from 'yargs'
import { hideBin } from 'yargs/helpers'
import { Registry } from './scripts/release/Registry'
import { Release } from './scripts/release/Release'
import { BUMPS, PRERELEASE_IDS } from './scripts/release/ReleaseVersion'
import { Workspace } from './scripts/release/Workspace'

const execFileAsync = promisify(execFile)

const argv = await yargs(hideBin(process.argv))
  .usage('Builds and publishes the packages. See docs/releasing.md.')
  .options({
    bump: { alias: 'b', choices: BUMPS, default: 'none' as const, describe: 'Version part to increment; none publishes the version in the manifests and resumes a release' },
    preid: { choices: PRERELEASE_IDS, describe: 'Channel of a prerelease bump' },
    package: { alias: 'p', type: 'string', describe: 'Publish only this package, by npm name or folder (needs --bump none)' },
    tag: { type: 'string', describe: 'npm dist-tag; derived from the version when omitted' },
    'dry-run': { type: 'boolean', default: false, describe: 'Check, build and pack without publishing, committing or changing a version' },
    git: { type: 'boolean', default: true, describe: 'Commit, tag and push the version before publishing (--no-git to skip)' },
    'allow-new': { type: 'boolean', default: false, describe: 'Allow packages that are not on the registry yet' },
    registry: { type: 'string', default: 'https://registry.npmjs.org', describe: 'npm registry' }
  })
  .strict()
  .alias('help', 'h')
  .parse()

const release = new Release({
  workspace: new Workspace(),
  registry: new Registry(argv.registry),
  log: console.log,
  async build(plan) {
    const filter = argv.package ? ['--package', argv.package] : []
    await execFileAsync('bun', ['run', 'build.ts', '--release-version', plan.version, ...filter], { maxBuffer: 64 * 1024 * 1024 })
  }
}, {
  bump: argv.bump,
  // `gh workflow run` sends an empty string for an input that was left blank.
  package: argv.package || undefined,
  tag: argv.tag || undefined,
  preid: argv.preid,
  dryRun: argv.dryRun,
  git: argv.git,
  allowNew: argv.allowNew
})

try {
  await release.run()
} catch (error) {
  console.error(`\n${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
