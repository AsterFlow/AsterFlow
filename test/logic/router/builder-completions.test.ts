// Requirement (A): the editor's real autocomplete (LanguageService) on the builder only
// offers building operations — including members coming from apparent types/augmentations,
// which a `keyof` does not catch.
import { describe, expect, test } from 'bun:test'
import { join } from 'path'
import ts from 'typescript'

const root = join(import.meta.dir, '../../..')
const probe = join(root, 'test', '__builder_completions_probe.ts')
const source = `import { Method, Router } from '@asterflow/router'
import '@asterflow/multipart'
import '@asterflow/jwt'
import '@asterflow/openapi'
import '@asterflow/csrf'
const base = new Method()
const typed = base.type(Method.POST)
const mp = typed.multipart({ avatar: { required: true } })
const jw = mp.jwt()
const oa = jw.openapi({ summary: 'x' })
const cs = oa.csrf({ header: 'X-A' })
const done = cs.handler(({ response }) => response.success({}))
const group = new Router({})
/*base*/base.;
/*typed*/typed.;
/*mp*/mp.;
/*jw*/jw.;
/*oa*/oa.;
/*cs*/cs.;
/*done*/done.;
/*group*/group.;
`

class CompletionProbe {
  readonly #service: ts.LanguageService

  constructor() {
    const config = ts.getParsedCommandLineOfConfigFile(join(root, 'tsconfig.json'), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} })
    if (!config) throw new Error('tsconfig.json not found')
    const read = (name: string) => (name === probe ? source : ts.sys.readFile(name))
    this.#service = ts.createLanguageService({
      getScriptFileNames: () => [probe],
      getScriptVersion: () => '1',
      getScriptSnapshot: (name) => {
        const text = read(name)
        return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text)
      },
      getCurrentDirectory: () => root,
      getCompilationSettings: () => config.options,
      getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
      fileExists: (name) => name === probe || ts.sys.fileExists(name),
      readFile: read,
      readDirectory: ts.sys.readDirectory,
      directoryExists: ts.sys.directoryExists,
      getDirectories: ts.sys.getDirectories
    })
  }

  /** Member names offered after `/*label*\/x.` (full list, of any kind). */
  after(label: string): string[] {
    const marker = `/*${label}*/`
    const position = source.indexOf('.;', source.indexOf(marker)) + 1
    const completions = this.#service.getCompletionsAtPosition(probe, position, {})
    return (completions?.entries ?? [])
      .map((entry) => entry.name)
      .sort()
  }
}

describe('builder autocomplete (LanguageService)', () => {
  const probeService = new CompletionProbe()
  // `cookies`: `@asterflow/csrf` loads `@asterflow/cookie` (transitive augmentation).
  const builder = ['cookies', 'csrf', 'handler', 'jwt', 'multipart', 'openapi', 'params', 'query', 'schema', 'type', 'use']

  test('new Method(). only offers operations', () => {
    expect(probeService.after('base')).toEqual(builder)
  })
  test('.type(Method.POST). and after each plugin extension', () => {
    for (const label of ['typed', 'mp', 'jw', 'oa', 'cs']) expect(probeService.after(label)).toEqual(builder)
  })
  test('nothing is offered after .handler()', () => {
    expect(probeService.after('done')).toEqual([])
  })
  test('new Router({}). only offers controller/path/type', () => {
    expect(probeService.after('group')).toEqual(['controller', 'path', 'type'])
  })
})
