import yargs from 'yargs'
import { hideBin } from 'yargs/helpers'
import { Builder } from './scripts/build/Builder'
import { Workspace } from './scripts/release/Workspace'

const argv = await yargs(hideBin(process.argv))
  .usage('Builds the packages into publish/<folder>.')
  .options({
    package: { alias: 'p', type: 'string', describe: 'Build only this package, by npm name or folder' },
    local: { type: 'boolean', default: false, describe: 'Pack the built packages into local-packages/*.tgz' },
    'release-version': { type: 'string', describe: 'Version of the built manifests, when it differs from the source ones' },
    'allow-version-mismatch': { type: 'boolean', default: false, describe: 'Build even when the packages have different versions' }
  })
  .strict()
  .alias('help', 'h')
  .parse()

try {
  await new Builder(new Workspace()).build({
    package: argv.package,
    version: argv.releaseVersion,
    allowVersionMismatch: argv.allowVersionMismatch,
    pack: argv.local
  })
} catch (error) {
  console.error(`Build failed:\n${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
