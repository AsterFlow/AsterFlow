import { expect, test } from 'bun:test'
import { Glob } from 'bun'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '../../..')
/** Running the CLI entry parses the arguments of this process. */
const ENTRY = 'packages/cli/src/index.ts'

test('every source module loads', async () => {
  const files = ['core', 'packages/*', 'plugins/*', 'dev/*']
    .flatMap((folder) => [...new Glob(`${folder}/src/**/*.ts`).scanSync(ROOT)])
    .filter((file) => file !== ENTRY && !file.endsWith('.d.ts') && !file.includes('node_modules'))

  expect(files.length).toBeGreaterThan(100)
  for (const file of files) await import(join(ROOT, file))
})
