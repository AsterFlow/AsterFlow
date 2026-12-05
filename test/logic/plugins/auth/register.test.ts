import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import ts from 'typescript'

/**
 * The `declare module '@asterflow/auth' { interface AuthRegister { user } }` augmentation
 * is global: in a test/types/ file it would leak into the whole program of the root tsconfig
 * (which includes test/types/ and the other type tests). Here it is compiled in an
 * isolated program, with the same options and paths as the root tsconfig.
 */
const ROOT = join(import.meta.dir, '../../../..')
const VIRTUAL = join(ROOT, 'test', '__auth-register-virtual__.ts')

const SOURCE = `
import { Method } from '@asterflow/router'
import type { AuthUser, AuthAmbientUser } from '@asterflow/auth'

declare module '@asterflow/auth' {
  interface AuthRegister { user: { id: string } }
}

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
const assert = <T extends true>() => {}

assert<Equal<AuthUser, { id: string }>>()
assert<Equal<AuthAmbientUser, { id: string }>>()

new Method({ path: '/me' }).auth().handler(({ request, response }) => {
  assert<Equal<typeof request.user, { id: string }>>()
  return response.success({ id: request.user.id })
})

new Method({ path: '/maybe' }).auth({ optional: true }).handler(({ request, response }) => {
  assert<Equal<typeof request.user, { id: string } | undefined>>()
  return response.success({})
})

// Negative control: proves that the assert fails when the types differ.
// @ts-expect-error AuthUser is not { id: number }
assert<Equal<AuthUser, { id: number }>>()
`

function compile(): string[] {
  const configPath = join(ROOT, 'tsconfig.json')
  const { config } = ts.readConfigFile(configPath, ts.sys.readFile)
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, ROOT, undefined, configPath)
  const host = ts.createCompilerHost(options)
  const getSourceFile = host.getSourceFile.bind(host)
  host.getSourceFile = (fileName, language, ...rest) => fileName === VIRTUAL
    ? ts.createSourceFile(fileName, SOURCE, language)
    : getSourceFile(fileName, language, ...rest)
  const fileExists = host.fileExists.bind(host)
  host.fileExists = (fileName) => fileName === VIRTUAL || fileExists(fileName)
  const program = ts.createProgram({ rootNames: [VIRTUAL], options: { ...options, noEmit: true }, host })
  return ts.getPreEmitDiagnostics(program, program.getSourceFile(VIRTUAL))
    .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
}

describe('AuthRegister augmentation', () => {
  test('declare module types AuthUser and request.user', () => {
    expect(compile()).toEqual([])
  }, 60_000)
})
