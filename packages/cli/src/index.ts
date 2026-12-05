#!/usr/bin/env node
import yargs from 'yargs'
import { hideBin } from 'yargs/helpers'
import { runAdd } from './commands/add'
import { runGenerate } from './commands/generate'
import { runInit } from './commands/init'
import { runList } from './commands/list'
import { CLI_VERSION } from './helpers/npmVersion'
import { RUNTIME_IDS } from './registry/runtimes'
import { pluginCatalog } from './registry/catalog/PluginCatalog'

// Wrapped in an async IIFE (no top-level `await`) so this also builds to
// CommonJS - `dist/cjs/index.cjs` is what the published `bin` entry runs,
// and CommonJS doesn't support top-level await at all.
void (async () => {
  await yargs(hideBin(process.argv))
    .scriptName('asterflow')
    .command(
      'init [directory]',
      'Scaffold a new AsterFlow project',
      (cmdYargs) => cmdYargs
        .positional('directory', {
          type: 'string',
          describe: 'Directory to create the project in (defaults to the current directory)'
        })
        .option('name', {
          type: 'string',
          describe: 'Project name (defaults to the directory name)'
        })
        .option('runtime', {
          type: 'string',
          describe: `Runtime to use (${RUNTIME_IDS.join(', ')})`
        })
        .option('plugins', {
          type: 'string',
          describe: `Comma-separated plugin ids (dependencies are added automatically): ${pluginCatalog.ids.join(', ')}`
        })
        .option('routes', {
          type: 'string',
          describe: `Comma-separated example route ids to scaffold, or "none" (${pluginCatalog.allExamples().map((example) => example.id).join(', ')})`
        })
        .option('examples', {
          type: 'boolean',
          describe: 'Scaffold example routes for the selected plugins (default: yes; --no-examples to skip)'
        })
        .option('install', {
          type: 'boolean',
          describe: 'Install dependencies (default: yes)'
        })
        .option('skip-install', {
          type: 'boolean',
          describe: 'Alias for --no-install'
        })
        .option('git', {
          type: 'boolean',
          describe: 'Initialize a git repository (default: yes)'
        })
        .option('use-npm', { type: 'boolean', describe: 'Install dependencies with npm' })
        .option('use-pnpm', { type: 'boolean', describe: 'Install dependencies with pnpm' })
        .option('use-yarn', { type: 'boolean', describe: 'Install dependencies with yarn' })
        .option('use-bun', { type: 'boolean', describe: 'Install dependencies with bun' })
        .option('yes', {
          type: 'boolean',
          describe: 'Accept defaults for anything not explicitly set, without prompting'
        }),
      async (argv) => {
        const packageManager = argv.useNpm ? 'npm' : argv.usePnpm ? 'pnpm' : argv.useYarn ? 'yarn' : argv.useBun ? 'bun' : undefined

        await runInit({
          directory: argv.directory,
          name: argv.name,
          runtime: argv.runtime,
          plugins: argv.plugins,
          routes: argv.routes,
          examples: argv.examples,
          install: argv.skipInstall ? false : argv.install,
          git: argv.git,
          packageManager,
          yes: argv.yes
        })
      }
    )
    .command(
      'add <names..>',
      'Add one or more plugins (and their example routes) to the current project',
      (cmdYargs) => cmdYargs
        .positional('names', {
          type: 'string',
          array: true,
          describe: 'Plugin names, comma- or space-separated, e.g. cors,jwt or cors jwt',
          demandOption: true
        })
        .option('examples', {
          type: 'boolean',
          describe: 'Write example routes for the added plugins (default: yes; never overwrites existing files)'
        })
        .option('dry-run', {
          type: 'boolean',
          describe: 'Show what would change without writing anything'
        })
        .option('install', {
          type: 'boolean',
          describe: 'Install the added packages (default: yes)'
        })
        .option('directory', {
          alias: 'C',
          type: 'string',
          describe: 'Project directory (defaults to the current directory)'
        }),
      async (argv) => {
        await runAdd({ names: argv.names, directory: argv.directory, examples: argv.examples, dryRun: argv.dryRun, install: argv.install })
      }
    )
    .command(
      'list',
      'List available plugins, their categories and example routes',
      (cmdYargs) => cmdYargs.option('json', { type: 'boolean', describe: 'Print as JSON' }),
      (argv) => runList({ json: argv.json })
    )
    .command(
      'generate [directory]',
      'Generate the static route manifest (@asterflow/fs)',
      (cmdYargs) => cmdYargs
        .positional('directory', {
          type: 'string',
          describe: 'Routes directory to scan (defaults to src/routes)'
        })
        .option('out', {
          alias: 'o',
          type: 'string',
          describe: 'Output file for the generated manifest (defaults to src/routes.gen.ts)'
        })
        .option('watch', {
          alias: 'w',
          type: 'boolean',
          describe: 'Regenerate whenever a file under the routes directory changes'
        })
        .option('types', {
          type: 'boolean',
          describe: 'Experimental: also generate the JSON Schema of every response (routes.types.gen.ts) from the handler types'
        })
        .option('check', {
          type: 'boolean',
          describe: 'Exit with 1 when a generated file is missing or stale (CI), without writing'
        })
        .option('tsconfig', {
          type: 'string',
          describe: 'tsconfig used by --types (defaults to the nearest tsconfig.json)'
        }),
      async (argv) => {
        await runGenerate({ directory: argv.directory, out: argv.out, watch: argv.watch, types: argv.types, check: argv.check, tsconfig: argv.tsconfig })
      }
    )
    .demandCommand(1, 'Specify a command: init, add, list or generate')
    .strict()
    // Explicit: yargs would read dist/cjs/package.json, which has no version.
    .version(CLI_VERSION)
    .help()
    .alias('help', 'h')
    .parse()
})().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
