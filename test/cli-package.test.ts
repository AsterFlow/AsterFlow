import { describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { EntryGenerator } from '../packages/cli/src/generators/appEntry'
import { ProjectPlan } from '../packages/cli/src/generators/ProjectPlan'
import { ADAPTER_REGISTRY } from '../packages/cli/src/registry/adapters'

const pkgDir = resolve(import.meta.dir, '../packages/cli')
const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) as Record<string, unknown> & { files: string[] }

describe('@asterflow/cli manifest', () => {
  test('is a command, not a library', () => {
    expect(pkg.bin).toEqual({ asterflow: 'dist/cjs/index.cjs' })
    for (const field of ['main', 'module', 'types', 'exports']) expect(pkg).not.toHaveProperty(field)
  })

  test('declares typescript, used only by `generate --types`, as an optional peer', () => {
    expect(pkg.peerDependencies).toHaveProperty('typescript')
    expect(pkg.peerDependenciesMeta).toEqual({ typescript: { optional: true } })
  })

  test('publishes only the templates that `init` copies', () => {
    expect(pkg.files).toContain('templates')
    expect(readdirSync(join(pkgDir, 'templates')).sort()).toEqual(['gitignore', 'tsconfig.json', 'tsdown.config.ts'])
    expect(existsSync(join(pkgDir, 'src/registry/templates.ts'))).toBe(false)
  })
})

describe('generated entry', () => {
  test('is a single idiomatic chain without the TS2589 workaround', () => {
    const plan = new ProjectPlan({ adapter: ADAPTER_REGISTRY.bun!, pluginIds: ['jwt'] })
    const entry = new EntryGenerator().render(plan)
    for (const gone of ['TS2589', 'MergeProps', 'const app', '.middleware({']) expect(entry).not.toContain(gone)
    expect(entry).toMatch(/export default new AsterFlow\([^\n]*\)\n {2}\.use\(jwtPlugin/)
    expect(entry).toContain('\n  .controller(')
  })

  test('imports src/lib/env first when the project has environment variables', () => {
    const entry = (pluginIds: string[]): string => new EntryGenerator().render(new ProjectPlan({ adapter: ADAPTER_REGISTRY.node!, pluginIds }))
    expect(entry(['jwt'])).toStartWith('import { env } from \'./lib/env\'\n')
    expect(entry(['cors'])).toStartWith('import \'./lib/env\'\n')
    expect(entry(['helmet'])).not.toContain('./lib/env')
  })
})
