import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'

const ROOT = join(import.meta.dir, '../../..')
const PLUGINS = ['multipart', 'static', 'compression', 'cors', 'helmet', 'rate-limit']

describe('published content plugins', () => {
  test.each(PLUGINS)('%s declares the core its types use as a peer', (name) => {
    const manifest = JSON.parse(readFileSync(join(ROOT, 'plugins', name, 'package.json'), 'utf8')) as Record<'dependencies' | 'peerDependencies', Record<string, string>>
    expect(manifest.peerDependencies).toEqual({ asterflow: 'workspace:*' })
    expect(manifest.dependencies).not.toHaveProperty('asterflow')
  })

  // `import(".")` in a declaration is a directory import, which the node16 and nodenext resolutions refuse.
  test('no entry declaration imports from its own directory', () => {
    const { config } = ts.readConfigFile(join(ROOT, 'tsconfig.json'), ts.sys.readFile) as { config: { compilerOptions: object } }
    const { options } = ts.convertCompilerOptionsFromJson(config.compilerOptions, ROOT)
    const entries = PLUGINS.map((name) => join(ROOT, 'plugins', name, 'src/index.ts'))
    const program = ts.createProgram(entries, { ...options, noEmit: false, composite: false, incremental: false, declaration: true, emitDeclarationOnly: true })
    for (const entry of entries) {
      let declaration = ''
      program.emit(program.getSourceFile(entry), (_, text) => { declaration = text }, undefined, true)
      expect(declaration).toContain('export')
      expect(declaration).not.toMatch(/import\("\.\/?"\)/)
    }
  }, 60_000)
})
