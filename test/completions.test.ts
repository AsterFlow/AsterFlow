// What the editor suggests (Ctrl+Space). Types can be right and the editor still suggest nothing:
// an options object inferred as one type parameter has no known keys while it is empty.
import { describe, expect, test } from 'bun:test'
import { join, resolve } from 'node:path'
import ts from 'typescript'

const ROOT = resolve(import.meta.dir, '..')
const FILE = join(ROOT, 'test', 'completions.virtual.ts')
const IMPORTS = `
import { AsterFlow } from 'asterflow'
import { adapters } from '@asterflow/adapter'
import { authPlugin } from '@asterflow/auth'
import { compressionPlugin } from '@asterflow/compression'
import { cookiePlugin } from '@asterflow/cookie'
import { corsPlugin } from '@asterflow/cors'
import { csrfPlugin } from '@asterflow/csrf'
import { fsRoutingPlugin } from '@asterflow/fs'
import { helmetPlugin } from '@asterflow/helmet'
import { httpProxyPlugin } from '@asterflow/http-proxy'
import { jwtPlugin } from '@asterflow/jwt'
import { multipartPlugin } from '@asterflow/multipart'
import { openapiPlugin } from '@asterflow/openapi'
import { Plugin } from '@asterflow/plugin'
import { rateLimitPlugin } from '@asterflow/rate-limit'
import { Method, Middleware, Router } from '@asterflow/router'
import { sessionPlugin } from '@asterflow/session'
import { staticPlugin } from '@asterflow/static'
import { websocketPlugin } from '@asterflow/websocket'
import { z } from 'zod'
const auth = new Middleware({ name: 'auth', onRun: ({ next }) => next({ user: { username: 'ana' } }) })
const plugin = Plugin.create({ name: 'p' }).config({ level: 1 })
`
const { options } = ts.parseJsonConfigFileContent(ts.readConfigFile(join(ROOT, 'tsconfig.json'), ts.sys.readFile).config, ts.sys, ROOT)
let text = ''
let version = 0
const service = ts.createLanguageService({
  getScriptFileNames: () => [FILE],
  getScriptVersion: (file) => file === FILE ? String(version) : '0',
  getScriptSnapshot: (file) => {
    const content = file === FILE ? text : ts.sys.readFile(file)
    return content === undefined ? undefined : ts.ScriptSnapshot.fromString(content)
  },
  getCurrentDirectory: () => ROOT,
  getCompilationSettings: () => options,
  getDefaultLibFileName: ts.getDefaultLibFilePath,
  fileExists: (file) => file === FILE || ts.sys.fileExists(file),
  readFile: ts.sys.readFile,
  readDirectory: ts.sys.readDirectory,
  directoryExists: ts.sys.directoryExists,
  getDirectories: ts.sys.getDirectories,
  realpath: ts.sys.realpath
})

/** Names suggested at `|`; empty when the editor only has the global names to offer. */
function suggest(code: string): string[] {
  const source = IMPORTS + code
  const position = source.indexOf('|', IMPORTS.length)
  text = source.slice(0, position) + source.slice(position + 1)
  version++
  const found = service.getCompletionsAtPosition(FILE, position, {})
  return found && !found.isGlobalCompletion ? found.entries.map(({ name }) => name).sort() : []
}

const verbs = ['all', 'delete', 'get', 'head', 'options', 'patch', 'post', 'put']
const methodOptions = ['handler', 'name', 'params', 'path', 'query', 'schema', 'type', 'use']

describe('the editor suggests', () => {
  const exact: [string, string[]][] = [
    ['new Method({ | })', methodOptions],
    ['new Method({\n  |\n})', methodOptions],
    ['new Method({ path: \'/x\', | })', methodOptions.filter((name) => name !== 'path')],
    ['new Method({ type: \'|\' })', verbs],
    ['new Method({ type: [\'|\'] })', verbs],
    ['new Method({ type: [\'get\', \'|\'] })', verbs],
    ['new Method().type(\'|\')', verbs],
    ['new Method({ use: auth, handler({ | }) {} })', ['instance', 'plugins', 'request', 'response', 'schema', 'url', 'user']],
    ['new Method({ handler({ | }) {}, use: [auth], query: z.object({ q: z.string() }) })', ['instance', 'plugins', 'query', 'request', 'response', 'schema', 'url', 'user']],
    ['new Method({ use: auth, handler: ({ user, response }) => response.success({ a: user.| }) })', ['username']],
    ['new Method({ schema: z.object({ name: z.string() }), handler: ({ schema: { | }, response }) => response.noContent() })', ['name']],
    ['new Method().use(auth).handler(({ | }) => {})', ['instance', 'plugins', 'request', 'response', 'schema', 'url', 'user']],
    ['new Router({ | })', ['controllers', 'description', 'name', 'path', 'use']],
    ['new Router({ path: \'/x\', | })', ['controllers', 'description', 'name', 'use']],
    ['new Middleware({ | })', ['name', 'onRun']],
    ['new Middleware({ name: \'x\', onRun({ | }) {} })', ['context', 'next', 'request', 'response', 'schema']],
    ['new AsterFlow({ | })', ['body', 'driver', 'logger', 'maxBodyBytes', 'trustProxy']],
    ['new AsterFlow().group({ | })', ['basePath', 'controllers']],
    ['Plugin.create({ | })', ['flatten', 'name']],
    ['new AsterFlow().use(plugin, { | })', ['level']]
  ]
  for (const [code, names] of exact) test(code, () => { expect(suggest(code)).toEqual(names) })

  // The options of a plugin change often: one known name shows that the editor has them.
  const included: [string, string][] = [
    ['new AsterFlow({ driver: adapters.node }).listen({ | })', 'port'],
    ['new AsterFlow({ driver: adapters.bun }).listen({ | })', 'port'],
    ['plugin.on(\'|\')', 'onRequest'],
    ['plugin.on(\'onRequest\', ({ | }) => {})', 'request'],
    ['new AsterFlow().use(authPlugin, { | })', 'strategies'],
    ['new AsterFlow().use(compressionPlugin, { | })', 'threshold'],
    ['new AsterFlow().use(cookiePlugin, { | })', 'secrets'],
    ['new AsterFlow().use(corsPlugin, { | })', 'origin'],
    ['new AsterFlow().use(csrfPlugin, { | })', 'secrets'],
    ['new AsterFlow().use(fsRoutingPlugin, { | })', 'routes'],
    ['new AsterFlow().use(helmetPlugin, { | })', 'strictTransportSecurity'],
    ['new AsterFlow().use(httpProxyPlugin, { | })', 'routes'],
    ['new AsterFlow().use(jwtPlugin, { | })', 'secret'],
    ['new AsterFlow().use(multipartPlugin, { | })', 'limits'],
    ['new AsterFlow().use(openapiPlugin, { | })', 'info'],
    ['new AsterFlow().use(rateLimitPlugin, { | })', 'limit'],
    ['new AsterFlow().use(sessionPlugin, { | })', 'secrets'],
    ['new AsterFlow().use(staticPlugin, { | })', 'root'],
    ['new AsterFlow().use(websocketPlugin, { | })', 'maxPayload'],
    ['new Method().cors({ | })', 'origin'],
    ['new Method().helmet({ | })', 'strictTransportSecurity'],
    ['new Method().rateLimit({ | })', 'limit'],
    ['new Method().openapi({ | })', 'summary'],
    ['new Method().multipart({ file: { | } })', 'maxSize'],
    ['new Method().multipart({ file: { mimeTypes: [\'|\'] } })', 'image/png'],
    ['new AsterFlow().use(jwtPlugin, { verify: { | } })', 'audience']
  ]
  for (const [code, name] of included) test(code, () => { expect(suggest(code)).toContain(name) })
})
