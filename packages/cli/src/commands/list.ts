import chalk from 'chalk'
import { CATEGORY_LABELS, pluginCatalog } from '../registry/catalog/PluginCatalog'
import type { ListOptions } from '../types/commands'

export function runList({ json = false }: ListOptions = {}): void {
  const rows = pluginCatalog.all().map((spec) => ({
    id: spec.id,
    packageName: spec.packageName,
    category: spec.category,
    description: spec.description,
    requires: [...spec.requires],
    examples: spec.examples.map((example) => `${example.method} ${example.urlPath}`)
  }))

  if (json) {
    console.log(JSON.stringify(rows, null, 2))
    return
  }

  console.log(chalk.bold('\nAvailable AsterFlow plugins:\n'))

  for (const [category, specs] of pluginCatalog.byCategory()) {
    console.log(chalk.bold(`${CATEGORY_LABELS[category]}`))
    for (const spec of specs) {
      const row = rows.find((entry) => entry.id === spec.id)!
      const extra = [
        row.examples.length > 0 ? chalk.green(`examples: ${row.examples.join(', ')}`) : chalk.gray('no example route'),
        ...(row.requires.length > 0 ? [chalk.yellow(`requires: ${row.requires.join(', ')}`)] : [])
      ]
      console.log(`  ${chalk.cyan(spec.id.padEnd(12))} ${chalk.gray(spec.packageName)}`)
      console.log(`  ${' '.repeat(12)} ${spec.description}`)
      console.log(`  ${' '.repeat(12)} ${extra.join('  ')}\n`)
    }
  }

  console.log(chalk.gray('Install with: asterflow add <name>[,<name>...]   or pick them in: asterflow init\n'))
}
