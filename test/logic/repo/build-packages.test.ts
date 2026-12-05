import { describe, expect, test } from 'bun:test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { Builder } from '../../../scripts/build/Builder'
import { Bundler } from '../../../scripts/build/Bundler'
import { Declarations } from '../../../scripts/build/Declarations'
import { Workspace } from '../../../scripts/release/Workspace'
import type { PackageManifest } from '../../../scripts/utils'
import { tempDir } from '../../helpers/temp-dir'

/** Creates a workspace from `path -> content`; manifests may be objects. */
function workspace(files: Record<string, string | Partial<PackageManifest>>): string {
  const root = tempDir('asterflow-build-')
  const base = {
    'tsconfig.json': JSON.stringify({ compilerOptions: { paths: { asterflow: ['./core/src/index.ts'], '@asterflow/*': ['./plugins/*/src/index.ts'] } } }),
    'core/package.json': { name: 'asterflow' },
    'core/src/index.ts': 'export class AsterFlow {}\n'
  }
  for (const [path, content] of Object.entries({ ...base, ...files })) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), typeof content === 'string' ? content : JSON.stringify({ version: '1.0.0', ...content }))
  }
  return root
}

/** Bundles `plugins/demo` and returns the output directory. */
async function bundle(root: string): Promise<string> {
  const outdir = join(root, 'out')
  await new Bundler(root).bundle(new Workspace(root).find('demo'), outdir)
  return outdir
}

describe('Bundler', () => {
  test('a workspace package stays an import, also under its bare name', async () => {
    const outdir = await bundle(workspace({
      'plugins/demo/package.json': { name: '@asterflow/demo', peerDependencies: { asterflow: 'workspace:*' } },
      'plugins/demo/src/index.ts': 'import { AsterFlow } from \'asterflow\'\nexport const app = new AsterFlow()\n'
    }))
    expect(readFileSync(join(outdir, 'mjs/index.js'), 'utf-8')).toContain('from "asterflow"')
    expect(readFileSync(join(outdir, 'cjs/index.cjs'), 'utf-8')).toContain('require("asterflow")')
    expect(readFileSync(join(outdir, 'mjs/index.js'), 'utf-8')).not.toContain('class AsterFlow')
  })

  test('fails when the bundle imports an undeclared package', async () => {
    const root = workspace({
      'plugins/demo/package.json': { name: '@asterflow/demo' },
      'plugins/demo/src/index.ts': 'import { readFile } from \'fs/promises\'\nimport { AsterFlow } from \'asterflow\'\nexport const app = [new AsterFlow(), readFile]\n'
    })
    await expect(bundle(root)).rejects.toThrow('@asterflow/demo: the bundle uses "asterflow", which is not in dependencies or peerDependencies')
  })

  test('fails when the bundle contains the source of another package', async () => {
    const root = workspace({
      'plugins/demo/package.json': { name: '@asterflow/demo' },
      'plugins/demo/src/index.ts': 'export { AsterFlow } from \'../../../core/src/index\'\n'
    })
    await expect(bundle(root)).rejects.toThrow('the bundle contains core/src/index.ts, which belongs to another package')
  })

  test('keeps blank lines, comments and slashes inside literals, and class names', async () => {
    const source = [
      'export const file = `import a\n\n// keep\n\nconst url = "http://a"\n`',
      'export const pattern = /^W\\//',
      'export class PublicName { static list = [1]; static make() { return new PublicName([...PublicName.list]) } }',
      'export class Loose { _Loose = 1; static read() { return new Loose()._Loose } }'
    ].join('\n')
    const outdir = await bundle(workspace({ 'plugins/demo/package.json': { name: '@asterflow/demo' }, 'plugins/demo/src/index.ts': source }))
    const built = createRequire(import.meta.url)(join(outdir, 'cjs/index.cjs'))
    expect(built.file).toBe('import a\n\n// keep\n\nconst url = "http://a"\n')
    expect(built.pattern.source).toBe('^W\\/')
    expect(built.PublicName.name).toBe('PublicName')
    expect(built.PublicName.make()).toBeInstanceOf(built.PublicName)
    expect(built.Loose.read()).toBe(1)
  })

  test('the version of the own package.json is the one being built', async () => {
    const root = workspace({
      'plugins/demo/package.json': { name: '@asterflow/demo', version: '3.0.0-beta.0' },
      'plugins/demo/src/index.ts': 'import * as all from \'../package.json\'\nimport pkg from \'../package.json\'\nexport const versions = [all.version, pkg.version]\n'
    })
    const outdir = join(root, 'out')
    await new Bundler(root).bundle(new Workspace(root).find('demo'), outdir, '3.0.0-beta.1')
    expect(createRequire(import.meta.url)(join(outdir, 'cjs/index.cjs')).versions).toEqual(['3.0.0-beta.1', '3.0.0-beta.1'])
    expect((await import(join(outdir, 'mjs/index.js'))).versions).toEqual(['3.0.0-beta.1', '3.0.0-beta.1'])
    for (const file of ['cjs/index.cjs', 'mjs/index.js']) expect(readFileSync(join(outdir, file), 'utf-8')).not.toContain('3.0.0-beta.0')
  })

  test('a command without exports gets only the CommonJS bundle', async () => {
    const outdir = await bundle(workspace({
      'plugins/demo/package.json': { name: '@asterflow/demo', bin: { demo: 'dist/cjs/index.cjs' } },
      'plugins/demo/src/index.ts': '#!/usr/bin/env node\nconsole.log(1)\n'
    }))
    expect(readFileSync(join(outdir, 'cjs/index.cjs'), 'utf-8')).toStartWith('#!/usr/bin/env node')
    expect(await Bun.file(join(outdir, 'mjs/index.js')).exists()).toBe(false)
  })
})

describe('Declarations', () => {
  const finish = async (files: Record<string, string>, manifest: Partial<PackageManifest> = {}): Promise<(file: string) => string> => {
    const root = workspace(files)
    await new Declarations(root, { name: '@asterflow/demo', version: '1.0.0', ...manifest }).finish()
    return (file) => readFileSync(join(root, file), 'utf-8')
  }

  test('relative specifiers get an extension, including "." and folders', async () => {
    const read = await finish({
      'index.d.ts': 'export * from \'./a\'\nimport \'./types/ext.d.ts\'\nexport type T = import("./types").T\n',
      'a.d.ts': 'export declare const a: import(".").T\n',
      'types/index.d.ts': 'export type T = import("..").T | import("../a.js").B\n',
      'types/ext.d.ts': 'declare module \'../a\' { interface B {} }\nexport {}\n'
    })
    expect(read('index.d.ts')).toBe('export * from \'./a.js\'\nimport \'./types/ext.js\'\nexport type T = import("./types/index.js").T\n')
    expect(read('a.d.ts')).toContain('import("./index.js").T')
    expect(read('types/index.d.ts')).toBe('export type T = import("../index.js").T | import("../a.js").B\n')
    expect(read('types/ext.d.ts')).toContain('declare module \'../a.js\'')
    expect(read('index.d.cts')).toBe(read('index.d.ts'))
  })

  test('fails for a specifier that leads nowhere or out of the package', async () => {
    await expect(finish({ 'index.d.ts': 'export * from \'./missing\'\nexport * from \'../outside\'\n' })).rejects.toThrow(/"\.\.\/outside", which is not in the package[\s\S]*"\.\/missing"/)
  })

  test('fails for undeclared packages, but not for built-ins or code in comments', async () => {
    const source = '/** @example import x from \'not-a-dependency\' */\nimport type { Server } from \'node:http\'\nimport type { Request } from \'express\'\nexport type R = Request | Server | import("zod").ZodType\n'
    await expect(finish({ 'index.d.ts': source })).rejects.toThrow(/^@asterflow\/demo: index\.d\.ts uses "express"[^\n]*\n@asterflow\/demo: index\.d\.ts uses "zod"[^\n]*$/)
    const read = await finish({ 'index.d.ts': source }, { peerDependencies: { '@types/express': '*' }, dependencies: { zod: '*' } })
    expect(read('index.d.ts')).toBe(source)
  })
})

describe('Builder', () => {
  test('refuses packages with different versions', async () => {
    const root = workspace({ 'plugins/demo/package.json': { name: '@asterflow/demo', version: '3.0.0' }, 'plugins/demo/src/index.ts': '' })
    await expect(new Builder(new Workspace(root), () => {}).build({ package: 'demo' })).rejects.toThrow('3.0.0: @asterflow/demo')
  })
})
