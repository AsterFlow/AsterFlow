import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test'
import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { c } from 'kfg'
import { z } from 'zod'
import { AsterFlow } from '../core/src/index'
import { Adapter } from '../packages/adapter/src/controllers/Adapter'
import { Runtime } from '../packages/adapter/src/types/adapter'
import { Plugin } from '../packages/plugin/src/controllers/Plugin'
import { AsterRequest } from '../packages/request/src/controllers/Request'
import { AsterResponse } from '../packages/response/src/controllers/Response'
import { Method, Middleware, RouteInspector, Router, type AnyRouter, type MethodProps } from '../packages/router/src/index'
import '@asterflow/multipart'
import { jwtPlugin } from '@asterflow/jwt'
import { csrfPlugin } from '@asterflow/csrf'
import {
  openapiPlugin,
  type JsonSchema,
  type OpenAPIObject,
  type OpenApiConfig,
  type OpenApiRouteSource,
  type ParameterObject
} from '../plugins/openapi/src/index'
import { OpenApiBuilder } from '../plugins/openapi/src/controllers/OpenApiBuilder'
import { OpenApiOptions } from '../plugins/openapi/src/controllers/OpenApiOptions'
import { OpenApiService } from '../plugins/openapi/src/controllers/OpenApiService'
import { ScalarPage } from '../plugins/openapi/src/controllers/ScalarPage'
import * as publicApi from '../plugins/openapi/src/index'

afterEach(() => {
  mock.restore()
})

// ---------- helpers ----------

/** The minimum of an app to dispatch requests (accepts any `AsterFlow`, no casts). */
interface DispatchApp {
  driver: { dispatch<T>(request: AsterRequest, send: (response: AsterResponse) => T | Promise<T>): Promise<T | undefined> }
}

function newApp() {
  return new AsterFlow({ driver: new Adapter({ runtime: Runtime.Node, listen: () => {} }) })
}

async function listen(app: { listen(...args: never[]): unknown }): Promise<void> {
  await Reflect.apply(app.listen, app, [{}])
}

/** App with the plugin, after `listen()` (as in production). `warn` captures the build warnings. */
async function makeApp(config?: OpenApiConfig, routes: AnyRouter[] = []) {
  const app = newApp().use(openapiPlugin, config)
  for (const route of routes) app.controller(route)
  const warn = spyOn(app.openapi.logger, 'warn').mockImplementation(() => {})
  await listen(app)
  return { app, warn }
}

function makeRequest(path: string, method = 'GET', headers: Record<string, string> = {}): AsterRequest {
  return new AsterRequest(new IncomingMessage(new Socket()), {
    getBody: async () => undefined,
    getHeaders: () => headers,
    getMethod: () => method,
    getPathname: () => path
  })
}

async function fetchApp(app: DispatchApp, path: string, method = 'GET', headers: Record<string, string> = {}): Promise<Response> {
  return (await app.driver.dispatch(makeRequest(path, method, headers), (response) => response.toResponse())) as Response
}

const ok = ({ response }: { response: AsterResponse }) => response.success({ ok: true })

function logger() {
  const warnings: string[] = []
  const details: Record<string, unknown>[] = []
  return {
    warnings,
    details,
    warn: (message: string, detail: Record<string, unknown> = {}) => { warnings.push(message); details.push(detail) },
    debug: () => {}
  }
}

function build(routes: OpenApiRouteSource[], config: OpenApiConfig = {}, reserved: string[] = []) {
  const log = logger()
  const doc = new OpenApiBuilder(OpenApiOptions.resolve(config), log).build(routes, reserved)
  assertOpenApi31(doc)
  return { doc, warnings: log.warnings, details: log.details }
}

/** Minimal builder input, from a real `Method`. */
// Real route -> `OpenApiRouteSource` (`definition` is the live state, through `RouteInspector`).
function entry(route: Method<MethodProps>, path?: string): OpenApiRouteSource {
  const def = RouteInspector.inspect(route)
  return { path: path ?? def.path, methods: def.methods, definition: def }
}

function collectRefs(value: unknown, refs: string[] = []): string[] {
  if (Array.isArray(value)) for (const item of value) collectRefs(item, refs)
  else if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      if (key === '$ref' && typeof item === 'string') refs.push(item)
      else collectRefs(item, refs)
    }
  }
  return refs
}

/** Basic OpenAPI 3.1.1 rules checked on every generated document. */
function assertOpenApi31(doc: OpenAPIObject): void {
  expect(doc.openapi).toMatch(/^3\.1\.\d+$/)
  expect(typeof doc.info.title).toBe('string')
  expect(typeof doc.info.version).toBe('string')
  expect(typeof doc.paths).toBe('object')

  // Components: valid names and every `$ref` resolves.
  const schemas = doc.components?.schemas ?? {}
  for (const name of Object.keys(schemas)) expect(name).toMatch(/^[a-zA-Z0-9._-]+$/)
  for (const ref of collectRefs(doc)) {
    expect(ref).toMatch(/^#\/components\/schemas\//)
    expect(schemas[ref.slice('#/components/schemas/'.length)]).toBeDefined()
  }

  const operationIds = new Set<string>()
  const skeletons = new Set<string>()
  const declaredTags = (doc.tags ?? []).map((tag) => tag.name)
  const schemes = Object.keys(doc.components?.securitySchemes ?? {})
  const checkSecurity = (security: Record<string, string[]>[] | undefined) => {
    for (const requirement of security ?? []) for (const name of Object.keys(requirement)) expect(schemes).toContain(name)
  }
  checkSecurity(doc.security)
  for (const tag of declaredTags) expect(typeof tag).toBe('string')

  for (const [key, item] of Object.entries(doc.paths)) {
    expect(key.startsWith('/')).toBe(true)
    const skeleton = key.replace(/\{[^}]*\}/g, '{}')
    expect(skeletons.has(skeleton)).toBe(false)
    skeletons.add(skeleton)
    const templated = [...key.matchAll(/\{([^}]*)\}/g)].map((match) => match[1])
    // Each template expression is unique (OAS 3.1 §4.8.2).
    expect(new Set(templated).size).toBe(templated.length)

    for (const operation of Object.values(item)) {
      if (!operation) continue
      expect(operationIds.has(operation.operationId)).toBe(false)
      operationIds.add(operation.operationId)
      for (const tag of operation.tags ?? []) expect(declaredTags).toContain(tag)

      const parameters: ParameterObject[] = operation.parameters ?? []
      const ids = parameters.map((parameter) => `${parameter.in}:${parameter.name}`)
      expect(new Set(ids).size).toBe(ids.length)
      for (const parameter of parameters) expect(('schema' in parameter) !== ('content' in parameter)).toBe(true)
      const pathParameters = parameters.filter((parameter) => parameter.in === 'path')
      expect(pathParameters.map((parameter) => parameter.name).sort()).toEqual([...templated].sort() as string[])
      for (const parameter of pathParameters) expect(parameter.required).toBe(true)

      const responses = Object.entries(operation.responses)
      expect(responses.length).toBeGreaterThan(0)
      for (const [code, response] of responses) {
        expect(code).toMatch(/^([1-5]\d\d|[1-5]XX|default)$/)
        expect(typeof response.description).toBe('string')
      }
      if (operation.requestBody) expect(Object.keys(operation.requestBody.content).length).toBeGreaterThan(0)
      checkSecurity(operation.security)
    }
  }
}

async function docOf(app: DispatchApp): Promise<OpenAPIObject> {
  const response = await fetchApp(app, '/openapi.json')
  const doc = await response.json() as OpenAPIObject
  assertOpenApi31(doc)
  return doc
}

// ---------- plugin end to end ----------

describe('openapi plugin: serving', () => {
  test('GET /openapi.json returns the default document with hardening headers', async () => {
    const { app } = await makeApp(undefined, [new Method({ path: '/hello' }).handler(ok)])

    const response = await fetchApp(app, '/openapi.json')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('cache-control')).toBe('no-cache')
    expect(response.headers.get('etag')).toMatch(/^"[\w-]+"$/)
    expect(response.headers.get('content-security-policy')).toBeNull()
    const doc = await response.json() as OpenAPIObject
    assertOpenApi31(doc)
    expect(doc.openapi).toBe('3.1.1')
    expect(doc.info).toEqual({ title: 'AsterFlow API', version: '1.0.0' })
    expect(Object.keys(doc.paths)).toEqual(['/hello'])
    expect(doc.paths['/hello']?.get?.responses).toEqual({ '200': { description: 'Successful response' } })
    expect(publicApi.default).toBe(openapiPlugin)
  })

  test('HEAD has the GET headers and an empty body; query string and trailing slash are served; POST falls through', async () => {
    const { app } = await makeApp()
    const get = await fetchApp(app, '/openapi.json')
    const getBody = await get.text()
    const head = await fetchApp(app, '/openapi.json', 'head')
    expect(head.status).toBe(200)
    expect(head.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(head.headers.get('content-length')).toBe(String(Buffer.byteLength(getBody)))
    expect(head.headers.get('etag')).toBe(get.headers.get('etag'))
    expect(await head.text()).toBe('')

    const docsHead = await fetchApp(app, '/docs', 'HEAD')
    expect(docsHead.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(await docsHead.text()).toBe('')

    expect((await fetchApp(app, '/openapi.json?x=1', 'get')).status).toBe(200)
    expect((await fetchApp(app, '/docs/')).status).toBe(200)
    expect((await fetchApp(app, '/openapi.json/')).status).toBe(200)
    const post = await fetchApp(app, '/openapi.json', 'POST')
    expect(post.status).toBe(404)
    expect((await post.json() as { code: string }).code).toBe('ROUTE_NOT_FOUND')
    expect((await fetchApp(app, '/other')).status).toBe(404)
  })

  test('If-None-Match revalidation answers 304 without a body', async () => {
    const { app } = await makeApp()
    const first = await fetchApp(app, '/openapi.json')
    const etag = first.headers.get('etag') as string
    for (const header of [etag, `W/${etag}`, `"other", ${etag}`, '*']) {
      for (const method of ['GET', 'HEAD']) {
        const cached = await fetchApp(app, '/openapi.json', method, { 'if-none-match': header })
        expect(cached.status).toBe(304)
        expect(cached.headers.get('etag')).toBe(etag)
        expect(await cached.text()).toBe('')
      }
    }
    expect((await fetchApp(app, '/openapi.json', 'GET', { 'if-none-match': '"stale"' })).status).toBe(200)

    const docs = await fetchApp(app, '/docs')
    expect((await fetchApp(app, '/docs', 'GET', { 'if-none-match': docs.headers.get('etag') as string })).status).toBe(304)

    // New routes change the document and the ETag.
    app.controller(new Method({ path: '/new' }).handler(ok))
    const changed = await fetchApp(app, '/openapi.json', 'GET', { 'if-none-match': etag })
    expect(changed.status).toBe(200)
    expect(changed.headers.get('etag')).not.toBe(etag)
  })

  test('docs page: SRI, CSP and hardening headers', async () => {
    const { app } = await makeApp()
    const response = await fetchApp(app, '/docs')
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('referrer-policy')).toBe('no-referrer')
    expect(response.headers.get('cache-control')).toBe('no-cache')
    // The exact script URL (not the whole jsDelivr origin) and the SRI hash.
    expect(response.headers.get('content-security-policy')).toBe(
      `script-src ${OpenApiOptions.SCALAR_CDN} '${OpenApiOptions.SCALAR_INTEGRITY}' ${app.openapi.cspHash()}; object-src 'none'; base-uri 'none'`
    )
    const html = await response.text()
    expect(html).toContain(`<script src="${OpenApiOptions.SCALAR_CDN}" integrity="${OpenApiOptions.SCALAR_INTEGRITY}" crossorigin="anonymous"></script>`)
    expect(html).toContain('createApiReference(\'#app\'')
    expect(html).toContain('"url":"/openapi.json"')
    expect(html).toContain('<title>AsterFlow API</title>')
    expect(app.openapi.html()).toBe(html)
    expect(app.openapi.html()).toBe(app.openapi.html())
  })

  test('custom docs options, escaping and header overrides', async () => {
    const { app } = await makeApp({
      jsonPath: 'api/spec.json/',
      docsPath: '/reference',
      headers: { 'Cache-Control': 'max-age=60', 'X-Extra': 'yes' },
      docs: {
        title: '</title><script>x</script>',
        cdn: '/static/scalar.js',
        integrity: 'sha384-abc"',
        configuration: { theme: '</script><b>' },
        headers: { 'Content-Security-Policy': false, 'Referrer-Policy': 'same-origin' }
      }
    })
    expect((await fetchApp(app, '/api/spec.json')).headers.get('cache-control')).toBe('max-age=60')
    const response = await fetchApp(app, '/reference')
    expect(response.headers.get('x-extra')).toBe('yes')
    expect(response.headers.get('referrer-policy')).toBe('same-origin')
    expect(response.headers.get('content-security-policy')).toBeNull()
    const html = await response.text()
    expect(html).toContain('<title>&#60;/title&#62;&#60;script&#62;x&#60;/script&#62;</title>')
    expect(html).toContain('<script src="/static/scalar.js" integrity="sha384-abc&#34;" crossorigin="anonymous"></script>')
    expect(html).toContain('"theme":"\\u003c/script\\u003e\\u003cb\\u003e"')
    expect(html).toContain('"url":"/api/spec.json"')
    expect(html).not.toContain('</script><b>')
    // Relative CDN: the CSP uses 'self'.
    expect(app.openapi.contentSecurityPolicy()).toBe(`script-src 'self' ${app.openapi.cspHash()}; object-src 'none'; base-uri 'none'`)
    expect((await fetchApp(app, '/docs')).status).toBe(404)
  })

  test('explicit undefined docs fields keep the defaults', async () => {
    const { app } = await makeApp({ docs: { cdn: undefined, title: undefined, configuration: undefined, integrity: undefined } })
    const html = await (await fetchApp(app, '/docs')).text()
    expect(html).toContain(OpenApiOptions.SCALAR_CDN)
    expect(html).toContain(`integrity="${OpenApiOptions.SCALAR_INTEGRITY}"`)
    expect(html).toContain('<title>AsterFlow API</title>')
  })

  test('per-request nonce: new value per response, in the HTML and in the CSP', async () => {
    let counter = 0
    const { app } = await makeApp({ docs: { nonce: (request) => `n${++counter}-${request.url.getPathname().length}` } })
    const first = await fetchApp(app, '/docs')
    const second = await fetchApp(app, '/docs')
    const html = await first.text()
    expect(html).toContain('<script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.76.4/dist/browser/standalone.js" integrity')
    expect(html).toContain('crossorigin="anonymous" nonce="n1-5"></script>')
    expect(html).toContain('<script nonce="n1-5">Scalar.createApiReference')
    expect(first.headers.get('content-security-policy')).toContain('\'nonce-n1-5\'')
    expect(await second.text()).toContain('nonce="n2-5"')
    expect(second.headers.get('content-security-policy')).toContain('\'nonce-n2-5\'')
    // Per-request nonce: no ETag (it would never match) and `no-store` (CSP3 §8.2).
    expect(first.headers.get('etag')).toBeNull()
    expect(first.headers.get('cache-control')).toBe('no-store')
    expect((await fetchApp(app, '/docs', 'GET', { 'if-none-match': '*' })).status).toBe(200)
    // HEAD: same size as the GET with nonce.
    const head = await fetchApp(app, '/docs', 'HEAD')
    expect(head.headers.get('content-length')).toBe(String(Buffer.byteLength(html)))
    expect(head.headers.get('cache-control')).toBe('no-store')
    // No explicit nonce: cached HTML without nonce.
    expect(app.openapi.html()).not.toContain('nonce=')
  })

  test('a function nonce never pollutes the shared HTML cache; docs.headers still win', async () => {
    const { app } = await makeApp({ docs: { nonce: () => 'constant', headers: { 'Cache-Control': 'private, max-age=5' } } })
    const first = await fetchApp(app, '/docs')
    const second = await fetchApp(app, '/docs')
    const body = await first.text()
    expect(await second.text()).toBe(body)
    expect(first.headers.get('etag')).toBeNull()
    expect(second.headers.get('etag')).toBeNull()
    expect(first.headers.get('cache-control')).toBe('private, max-age=5')
    expect(body).toContain('nonce="constant"')
    expect(app.openapi.html()).not.toContain('nonce=')
  })

  test('a fixed nonce still works but is cached and warned about', async () => {
    const log = logger()
    const service = new OpenApiService({ routes: { list: () => [] } }, { docs: { nonce: 'bjE=' } }, log)
    expect(log.warnings).toEqual(['docs.nonce is a fixed string: a CSP nonce must be unique per response; pass a function instead'])
    expect(service.html()).toContain('nonce="bjE="')
    expect(service.html()).toBe(service.html('bjE='))
    expect(service.html('other')).toContain('nonce="other"')
    const response = (await service.handle(makeRequest('/docs'), new AsterResponse()))!.toResponse()
    expect(response.headers.get('etag')).toMatch(/^"[\w-]+"$/)
    expect(response.headers.get('cache-control')).toBe('no-cache')
  })

  test('invalid nonces never reach the CSP header', async () => {
    const log = logger()
    const fixed = new OpenApiService({ routes: { list: () => [] } }, { docs: { nonce: 'n"1' } }, log)
    expect(log.warnings).toEqual(['docs.nonce is not a valid CSP nonce (base64 characters only); it was ignored'])
    expect(fixed.html()).not.toContain('nonce=')

    const injection = 'abc\'; script-src * \'unsafe-inline'
    expect(() => fixed.contentSecurityPolicy(injection)).toThrow(TypeError)
    expect(() => fixed.html(injection)).toThrow('Invalid CSP nonce')
    expect(() => fixed.html('a\r\nX-Evil: 1')).toThrow(TypeError)
    expect(fixed.contentSecurityPolicy('YWJj+/_-==')).toContain('\'nonce-YWJj+/_-==\'')

    const { app, warn } = await makeApp({ docs: { nonce: () => injection } })
    const response = await fetchApp(app, '/docs')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-security-policy')).toBe(app.openapi.contentSecurityPolicy())
    expect(response.headers.get('content-security-policy')).not.toContain('nonce')
    expect(await response.text()).not.toContain('nonce=')
    expect(warn).toHaveBeenCalledWith('docs.nonce returned an invalid CSP nonce (base64 characters only); the page was sent without it')
  })

  test('the script hash matches the inline script', () => {
    const page = new ScalarPage({ title: 't', cdn: 'https://cdn.example/s.js', specUrl: '/s.json' })
    const hash = new Bun.CryptoHasher('sha256').update(page.inlineScript).digest('base64')
    expect(page.inlineHash).toBe(`'sha256-${hash}'`)
    expect(page.render()).toContain(`<script>${page.inlineScript}</script>`)
    expect(page.render()).toContain('<script src="https://cdn.example/s.js"></script>')
  })

  test('the CSP allows the exact script URL, not the CDN origin', () => {
    const source = (cdn: string, integrity?: string | false) => new ScalarPage({ title: 't', cdn, specUrl: '/', integrity })
    expect(source('https://cdn.example/s.js').cdnSource).toBe('https://cdn.example/s.js')
    expect(source('https://cdn.example/a;b,c.js?v=1#x').cdnSource).toBe('https://cdn.example/a%3Bb%2Cc.js')
    expect(source('https://cdn.example').cdnSource).toBe('https://cdn.example')
    expect(source('http://cdn.example:8080/').cdnSource).toBe('http://cdn.example:8080')
    expect(source('data:text/javascript,1').cdnSource).toBeUndefined()
    expect(source('/static/s.js').cdnSource).toBeUndefined()

    const page = source('https://cdn.example/s.js', 'sha384-AbC+/= sha512-xyz bad-token \'x\'')
    expect(page.scriptSources).toBe(`https://cdn.example/s.js 'sha384-AbC+/=' 'sha512-xyz' ${page.inlineHash}`)
    expect(source('/s.js', false).scriptSources).toBe(`'self' ${page.inlineHash}`)
    expect(ScalarPage.isValidNonce('abc')).toBe(true)
    expect(ScalarPage.isValidNonce('a b')).toBe(false)
  })

  test('disabled endpoints fall through; the document is still available', async () => {
    const { app } = await makeApp({ jsonPath: false, docsPath: false })
    expect((await fetchApp(app, '/openapi.json')).status).toBe(404)
    expect((await fetchApp(app, '/docs')).status).toBe(404)
    expect(app.openapi.document().paths).toEqual({})
    expect(() => app.openapi.html()).toThrow('OpenAPI docs page is disabled')
    expect(() => app.openapi.cspHash()).toThrow('OpenAPI docs page is disabled')
  })

  test('enabled: false turns both endpoints off', async () => {
    const shadow = new Method({ path: '/openapi.json' }).handler(({ response }) => response.success({ real: true }))
    const { app, warn } = await makeApp({ enabled: false }, [shadow])
    expect(await (await fetchApp(app, '/openapi.json')).json()).toEqual({ real: true })
    expect((await fetchApp(app, '/docs')).status).toBe(404)
    // Nothing is shadowed: the real route stays in the document.
    expect(Object.keys(app.openapi.document().paths)).toEqual(['/openapi.json'])
    expect(warn).not.toHaveBeenCalled()
  })

  test('authorize gates both endpoints', async () => {
    const calls: string[] = []
    const { app } = await makeApp({
      authorize: async (request, response) => {
        calls.push(request.url.getPathname())
        const token = request.getHeaders().authorization
        if (token === 'custom') return response.unauthorized({ error: 'UNAUTHORIZED', code: 'NEED_LOGIN', message: 'Login' })
        return token === 'ok'
      }
    })
    const denied = await fetchApp(app, '/openapi.json')
    expect(denied.status).toBe(403)
    expect(await denied.json()).toEqual({ error: 'FORBIDDEN', code: 'OPENAPI_FORBIDDEN', message: 'Access to the API documentation is not allowed' })
    const custom = await fetchApp(app, '/docs', 'GET', { authorization: 'custom' })
    expect(custom.status).toBe(401)
    expect((await custom.json() as { code: string }).code).toBe('NEED_LOGIN')
    expect((await fetchApp(app, '/docs', 'GET', { authorization: 'ok' })).status).toBe(200)
    expect((await fetchApp(app, '/other', 'GET', { authorization: 'ok' })).status).toBe(404)
    const head = await fetchApp(app, '/openapi.json', 'HEAD', { authorization: 'ok' })
    expect(head.status).toBe(200)
    expect(head.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(await head.text()).toBe('')
    const deniedHead = await fetchApp(app, '/openapi.json', 'HEAD')
    expect(deniedHead.status).toBe(403)
    expect(deniedHead.headers.get('x-content-type-options')).toBe('nosniff')
    expect(deniedHead.headers.get('cache-control')).toBe('no-store')
    expect(await deniedHead.text()).toBe('')
    const forbidden = await fetchApp(app, '/openapi.json', 'GET')
    expect(forbidden.headers.get('cache-control')).toBe('no-store')
    expect((await forbidden.json() as { code: string }).code).toBe('OPENAPI_FORBIDDEN')
    expect(calls).toEqual(['/openapi.json', '/docs', '/docs', '/openapi.json', '/openapi.json', '/openapi.json'])
  })

  test('path collisions are reported', async () => {
    const log = logger()
    const same = new OpenApiService({ routes: { list: () => [] } }, { jsonPath: '/spec', docsPath: '/spec/' }, log)
    expect(() => same.html()).toThrow()
    // The JSON wins: the docs page on the same path is disabled.
    const spec = (await same.handle(makeRequest('/spec'), new AsterResponse()))!.toResponse()
    expect(spec.status).toBe(200)
    expect(spec.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(await spec.json()).toEqual(same.document())

    const root = new OpenApiService({ routes: { list: () => [] } }, { jsonPath: '', docsPath: false }, log)
    expect(root.options.jsonPath).toBe('/')
    const rootResponse = (await root.handle(makeRequest('/'), new AsterResponse()))!.toResponse()
    expect(rootResponse.status).toBe(200)
    expect(rootResponse.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect((await rootResponse.json() as OpenAPIObject).openapi).toBe('3.1.1')

    new OpenApiService({ routes: { list: () => [] } }, { docs: { cdn: 'https://other.example/s.js' } }, log)
    expect(log.warnings).toEqual([
      'OpenAPI docs page disabled: docsPath is the same as jsonPath',
      'An OpenAPI endpoint is served at `/` and shadows the root route',
      'docs.cdn is set without docs.integrity: the Scalar script is loaded without Subresource Integrity'
    ])
  })

  test('docs without a spec url are disabled with a warning', async () => {
    const log = logger()
    const service = new OpenApiService({ routes: { list: () => [] } }, { jsonPath: false }, log)
    expect(log.warnings).toEqual(['OpenAPI docs page disabled: jsonPath is false and docs.specUrl is not set'])
    expect(service.handle(makeRequest('/docs'), new AsterResponse())).toBeUndefined()
    expect(() => service.html()).toThrow('OpenAPI docs page is disabled')

    const { app } = await makeApp({ jsonPath: false, docs: { specUrl: 'https://x/spec.json' } })
    const html = await (await fetchApp(app, '/docs')).text()
    expect(html).toContain('"url":"https://x/spec.json"')
  })

  test('a real route on jsonPath is shadowed for GET/HEAD and omitted from the document', async () => {
    const real = new Method({ path: '/openapi.json', methods: ['get', 'post'] }).handler(({ response }) => response.success({ real: true }))
    const { app, warn } = await makeApp(undefined, [real])
    const doc = await docOf(app)
    expect(doc.openapi).toBe('3.1.1')
    expect(Object.keys(doc.paths['/openapi.json'] ?? {})).toEqual(['post'])
    expect(await (await fetchApp(app, '/openapi.json', 'POST')).json()).toEqual({ real: true })
    expect(warn).toHaveBeenCalledWith('Route shadowed by the OpenAPI endpoint; omitted from the document', { Method: 'GET', Path: '/openapi.json' })
  })

  test('another plugin registered first can protect the docs', async () => {
    const guard = Plugin.create({ name: 'guard' }).on('onRequest', ({ response }) => response.unauthorized({ error: 'UNAUTHORIZED', code: 'NO', message: 'no' }))
    const first = newApp().use(guard).use(openapiPlugin)
    await listen(first)
    expect((await fetchApp(first, '/docs')).status).toBe(401)
    const after = newApp().use(openapiPlugin).use(guard)
    await listen(after)
    expect((await fetchApp(after, '/docs')).status).toBe(200)
  })

  test('the service is stored on the plugin context without leaking to handlers', async () => {
    let seen: Record<PropertyKey, unknown> = {}
    // The core passes the merged plugin context in `plugins` (not typed in the handler).
    const probe = new Method({ path: '/ctx' }).handler((args) => {
      seen = (args as unknown as { plugins: Record<PropertyKey, unknown> }).plugins
      return args.response.success({ ok: true })
    })
    const { app } = await makeApp({ info: { title: 'Ctx' } }, [probe])
    await fetchApp(app, '/ctx')
    expect(seen.info).toBeUndefined()
    expect(app.plugin(publicApi.openapiPlugin)?.info).toEqual({ title: 'Ctx' })
    expect(OpenApiService.CONTEXT_KEY in seen).toBe(false)
    expect(Object.keys(seen)).not.toContain('jsonPath')
  })
})

describe('openapi plugin: config and cache', () => {
  test('partial config is completed and apps are isolated', async () => {
    const { app } = await makeApp({
      info: { title: 'Pets' },
      servers: [{ url: 'https://api.example' }],
      tags: [{ name: 'pets', description: 'Pets' }],
      externalDocs: { url: 'https://docs.example' },
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      security: [{ bearer: [] }]
    })
    const { app: other } = await makeApp({ info: { version: '9.9.9' } })
    const doc = await docOf(app)
    expect(doc.info).toEqual({ title: 'Pets', version: '1.0.0' })
    expect(doc.servers).toEqual([{ url: 'https://api.example' }])
    expect(doc.tags).toEqual([{ name: 'pets', description: 'Pets' }])
    expect(doc.externalDocs).toEqual({ url: 'https://docs.example' })
    expect(doc.components?.securitySchemes).toEqual({ bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } })
    expect(doc.security).toEqual([{ bearer: [] }])
    expect((await docOf(other)).info).toEqual({ title: 'AsterFlow API', version: '9.9.9' })
    expect(OpenApiOptions.DEFAULTS).toEqual({ enabled: true, jsonPath: '/openapi.json', docsPath: '/docs', errorResponses: true, autoSecurity: true })
  })

  test('document is cached, rebuilt on new routes and on invalidate', async () => {
    const spy = spyOn(OpenApiBuilder.prototype, 'build')
    const { app } = await makeApp(undefined, [new Method({ path: '/a' }).handler(ok)])
    const first = app.openapi.document()
    expect(app.openapi.document()).toEqual(first)
    expect(app.openapi.toJSON()).toBe(app.openapi.toJSON())
    await fetchApp(app, '/openapi.json')
    await fetchApp(app, '/openapi.json')
    expect(spy).toHaveBeenCalledTimes(1)

    app.controller(new Method({ path: '/b' }).handler(ok))
    const second = app.openapi.document()
    expect(Object.keys(second.paths)).toEqual(['/a', '/b'])

    app.openapi.invalidate()
    expect(app.openapi.document()).toEqual(second)
    expect(JSON.parse(app.openapi.toJSON())).toEqual(second)
    expect(spy).toHaveBeenCalledTimes(3)
  })

  test('changing an already-registered route needs invalidate() (cache keyed on the route count)', async () => {
    const route = new Method({ path: '/a' }).openapi({ summary: 'Before' }).handler(ok)
    const { app } = await makeApp(undefined, [route])
    expect(app.openapi.document().paths['/a']?.get?.summary).toBe('Before')
    RouteInspector.inspect(route).extensions.openapi = { summary: 'After' }
    expect(app.openapi.document().paths['/a']?.get?.summary).toBe('Before')
    app.openapi.invalidate()
    expect(app.openapi.document().paths['/a']?.get?.summary).toBe('After')
    expect((await docOf(app)).paths['/a']?.get?.summary).toBe('After')
  })

  test('bigint defaults serialize: document(), toJSON() and GET /openapi.json', async () => {
    const route = new Method({ path: '/n', methods: ['post'], schema: z.object({ n: z.bigint().default(1n) }) }).handler(ok)
    const { app } = await makeApp(undefined, [route])
    expect(() => JSON.stringify(app.openapi.document())).not.toThrow()
    const response = await fetchApp(app, '/openapi.json')
    expect(response.status).toBe(200)
    const doc = await response.json() as OpenAPIObject
    expect(doc.paths['/n']?.post?.requestBody?.content['application/json']?.schema).toEqual({
      type: 'object', properties: { n: { type: 'integer', format: 'int64', default: 1 } }
    })
    expect(JSON.parse(app.openapi.toJSON())).toEqual(doc)
  })

  test('a failed build is not retried on every request', async () => {
    const log = logger()
    let calls = 0
    let broken = true
    const good: OpenApiRouteSource = entry(new Method({ path: '/ok' }).handler(ok))
    const bad = {
      path: '/bad',
      methods: ['get'],
      get definition(): OpenApiRouteSource['definition'] {
        calls += 1
        if (broken) throw new Error('route exploded')
        return good.definition
      }
    } satisfies OpenApiRouteSource
    const routes: OpenApiRouteSource[] = [bad]
    const service = new OpenApiService({ routes: { list: () => routes } }, {}, log)
    expect(() => service.document()).toThrow('route exploded')
    expect(() => service.toJSON()).toThrow('route exploded')
    expect(calls).toBe(1)
    expect(log.warnings).toEqual(['OpenAPI document build failed; cached until routes change or invalidate()'])

    // New routes: tries again.
    routes.push(good)
    expect(() => service.document()).toThrow('route exploded')
    expect(calls).toBe(2)

    broken = false
    service.invalidate()
    expect(Object.keys(service.document().paths)).toEqual(['/bad', '/ok'])
  })

  test('document() returns a copy: mutating it does not touch the cache', async () => {
    const { app } = await makeApp(undefined, [new Method({ path: '/a' }).handler(ok)])
    const doc = app.openapi.document()
    doc.info.title = 'mutated'
    delete doc.paths['/a']
    expect(app.openapi.document().info.title).toBe('AsterFlow API')
    expect(JSON.parse(app.openapi.toJSON()).paths['/a']).toBeDefined()
  })

  test('exclude RegExps with g/y flags are stateless', () => {
    const paths = ['/internal/a', '/internal/b', '/internal/c', '/kept']
    const routes = paths.map((path) => entry(new Method({ path }).handler(ok)))
    const options = OpenApiOptions.resolve({ exclude: [/^\/internal/g, /never/y, 'x'] })
    const builder = new OpenApiBuilder(options, logger())
    for (let round = 0; round < 2; round += 1) expect(Object.keys(builder.build(routes).paths)).toEqual(['/kept'])
    expect(options.exclude).toEqual([/^\/internal/, /never/, 'x'])
  })

  test('resolve() copies servers, tags, security and exclude defensively', () => {
    const servers = [{ url: 'https://a.example' }, { url: 'https://b.example', description: 'B' }]
    const tags = [{ name: 'a' }, { name: 'b', description: 'B' }]
    const security: Record<string, string[]>[] = [{ bearer: [] }, { key: ['read'] }]
    const exclude = [/^\/x/g, '/y']
    const options = OpenApiOptions.resolve({ servers, tags, security, exclude })
    expect(options.servers).toEqual(servers)
    expect(options.servers).not.toBe(servers)
    options.servers?.forEach((server, index) => expect(server).not.toBe(servers[index]))
    expect(options.tags).toEqual(tags)
    expect(options.tags).not.toBe(tags)
    options.tags.forEach((tag, index) => expect(tag).not.toBe(tags[index]))
    expect(options.security).toEqual(security)
    expect(options.security).not.toBe(security)
    options.security?.forEach((requirement, index) => expect(requirement).not.toBe(security[index]))
    expect(options.exclude).not.toBe(exclude)
    expect(options.exclude).toEqual([/^\/x/, '/y'])
    expect((options.exclude[0] as RegExp).flags).toBe('')
    expect(OpenApiOptions.normalizePath('docs/')).toBe('/docs')
    expect(OpenApiOptions.normalizePath('/')).toBe('/')
    expect(OpenApiOptions.resolve({ jsonPath: false }).jsonPath).toBe(false)
  })

  test('the route extension stores metadata and keeps the chain', () => {
    const builder = new Method({ path: '/a' })
    builder.openapi({ summary: 'A' })
    expect(RouteInspector.inspect(builder).extensions.openapi).toBeUndefined()
    const route = builder.openapi({ summary: 'B' }).handler(ok)
    expect(RouteInspector.inspect(route).extensions.openapi).toEqual({ summary: 'B' })
  })
})

// ---------- builder ----------

describe('OpenApiBuilder: operations', () => {
  test('route metadata', () => {
    const route = new Method({ path: '/pets/:id.number', methods: ['put'], name: 'updatePetRoute' })
      .openapi({
        description: 'Updates a pet',
        tags: ['pets', 'extra'],
        operationId: 'updatePet',
        deprecated: true,
        externalDocs: { url: 'https://x' },
        parameters: [{ name: 'id', in: 'path', required: true, description: 'Pet id' }, { name: 'x-trace', in: 'header' }, { name: 'c', in: 'cookie', content: { 'application/json': {} } }],
        query: z.object({ page: z.number(), q: z.string().optional() }),
        headers: z.object({ 'x-key': z.string(), Authorization: z.string(), accept: z.string() })
      })
      .handler(ok)
    const { doc, warnings } = build([entry(route)], { tags: [{ name: 'pets' }] })
    expect(doc.tags).toEqual([{ name: 'pets' }, { name: 'extra' }])
    expect(doc.paths['/pets/{id}']?.put).toEqual({
      operationId: 'updatePet',
      summary: 'updatePetRoute',
      description: 'Updates a pet',
      tags: ['pets', 'extra'],
      deprecated: true,
      externalDocs: { url: 'https://x' },
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'number' }, description: 'Pet id' },
        { name: 'page', in: 'query', required: true, schema: { type: 'number' } },
        { name: 'q', in: 'query', required: false, schema: { type: 'string' } },
        { name: 'x-key', in: 'header', required: true, schema: { type: 'string' } },
        { name: 'x-trace', in: 'header', schema: { type: 'string' } },
        { name: 'c', in: 'cookie', content: { 'application/json': {} } }
      ],
      responses: { '200': { description: 'Successful response' } }
    })
    expect(warnings).toEqual([
      'OpenAPI ignores Accept, Content-Type and Authorization header parameters',
      'OpenAPI ignores Accept, Content-Type and Authorization header parameters'
    ])
  })

  test('user JSON is copied, never aliased into the document', () => {
    const externalDocs = { url: 'https://x' }
    const headers = { 'x-id': { schema: { type: 'string' } } }
    const raw: JsonSchema = { type: 'string' }
    const parameter: ParameterObject = { name: 'p', in: 'query', schema: { type: 'string' } }
    const route = new Method({ path: '/a' }).openapi({ externalDocs, parameters: [parameter], responses: { 200: { schema: raw, headers } } }).handler(ok)
    const { doc } = build([entry(route)])
    const operation = doc.paths['/a']?.get
    expect(operation?.externalDocs).toEqual(externalDocs)
    expect(operation?.externalDocs).not.toBe(externalDocs)
    expect(operation?.responses['200']?.headers).not.toBe(headers)
    expect(operation?.responses['200']?.content?.['application/json']?.schema).not.toBe(raw)
    expect(operation?.parameters?.[0]?.schema).not.toBe(parameter.schema)
  })

  test('operations never share objects (verbs, path variants, all expansion)', () => {
    const route = new Method({ path: '/a/[[...x]]', methods: ['get', 'post'], schema: z.object({ a: z.string() }) })
      .openapi({ security: [{ bearer: ['read'] }] })
      .handler(ok)
    const { doc } = build([entry(route)], { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } })
    const keys = Object.keys(doc.paths)
    expect(keys.length).toBe(2)
    const operations = keys.flatMap((key) => [doc.paths[key]?.get, doc.paths[key]?.post])
    for (const [index, operation] of operations.entries()) {
      for (const other of operations.slice(index + 1)) {
        expect(operation?.responses).not.toBe(other?.responses)
        expect(operation?.security).not.toBe(other?.security)
        expect(operation?.security?.[0]?.bearer).not.toBe(other?.security?.[0]?.bearer)
      }
    }
    const [firstPost, secondPost] = keys.map((key) => doc.paths[key]?.post)
    expect(firstPost?.requestBody).toEqual(secondPost?.requestBody)
    expect(firstPost?.requestBody).not.toBe(secondPost?.requestBody)
    expect(firstPost?.responses).toEqual(secondPost?.responses)
  })

  test('non-object query/headers schemas are ignored', () => {
    const route = new Method({ path: '/a' }).openapi({ query: z.string(), headers: c.object({}) }).handler(ok)
    const { doc, warnings } = build([entry(route)])
    expect(doc.paths['/a']?.get?.parameters).toBeUndefined()
    expect(warnings).toEqual(['OpenAPI parameters schema must be an object; ignored'])
  })

  test('hide and exclude', () => {
    const routes = [
      new Method({ path: '/hidden' }).openapi({ hide: true, tags: ['secret'] }).handler(ok),
      new Method({ path: '/internal/a' }).handler(ok),
      new Method({ path: '/health' }).handler(ok),
      new Method({ path: '/kept' }).handler(ok)
    ].map((route) => entry(route))
    const { doc } = build(routes, { exclude: ['/health', /^\/internal/] })
    expect(Object.keys(doc.paths)).toEqual(['/kept'])
    expect(doc.tags).toBeUndefined()
  })

  test('query templates in the route path become parameters', () => {
    const route = new Method({ path: '/s?page.number=1' }).handler(ok)
    expect(build([entry(route)]).doc.paths['/s']?.get?.parameters).toEqual([{ name: 'page', in: 'query', required: false, schema: { type: 'number', default: 1 } }])
  })

  test('responses', () => {
    const route = new Method({ path: '/r', methods: ['post'] })
      .openapi({
        responses: {
          200: z.object({ id: z.number() }),
          201: { description: 'Created', schema: c.string(), contentType: 'text/plain', headers: { 'x-id': { schema: { type: 'string' } } } },
          202: { schema: { type: 'string', format: 'uuid' } },
          '4XX': { description: 'Client error' },
          404: {},
          default: {},
          ...{ 299: undefined } as object,
          ...{ '6XX': {}, nope: {} } as object
        }
      })
      .handler(ok)
    const { doc, warnings } = build([entry(route)])
    expect(doc.paths['/r']?.post?.responses).toEqual({
      '200': { description: 'OK', content: { 'application/json': { schema: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'] } } } },
      '201': { description: 'Created', headers: { 'x-id': { schema: { type: 'string' } } }, content: { 'text/plain': { schema: { type: 'string' } } } },
      '202': { description: 'Accepted', content: { 'application/json': { schema: { type: 'string', format: 'uuid' } } } },
      '299': { description: 'Successful response' },
      '404': { description: 'Not Found' },
      '4XX': { description: 'Client error' },
      default: { description: 'Default response' }
    })
    expect(warnings).toEqual(['Invalid OpenAPI response key; ignored', 'Invalid OpenAPI response key; ignored'])
    expect(OpenApiBuilder.describeStatus('3XX')).toBe('Response 3XX')
    expect(OpenApiBuilder.describeStatus('2XX')).toBe('Successful response')
    expect(OpenApiBuilder.describeStatus('422')).toBe('Unprocessable Entity')
  })

  test('request bodies and validation errors', () => {
    const required = new Method({ path: '/a', methods: ['post'], schema: z.object({ name: z.string() }) }).handler(ok)
    const optional = new Method({ path: '/b', methods: ['post'], schema: z.object({ name: z.string() }).optional() })
      .openapi({ requestBody: { description: 'Body', contentType: 'application/x-www-form-urlencoded' } })
      .handler(ok)
    const forced = new Method({ path: '/c', methods: ['post'], schema: z.string() }).openapi({ requestBody: { required: false }, responses: { 422: { description: 'Custom' } } }).handler(ok)
    const { doc } = build([entry(required), entry(optional), entry(forced)])

    expect(doc.paths['/a']?.post?.requestBody).toEqual({
      required: true,
      content: { 'application/json': { schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } } }
    })
    expect(doc.paths['/a']?.post?.responses['422']).toEqual({
      description: 'Validation failed',
      content: { 'application/json': { schema: OpenApiBuilder.VALIDATION_ERROR } }
    })
    expect(doc.components?.schemas?.ErrorBody).toEqual(OpenApiBuilder.ERROR_BODY)
    expect(doc.paths['/b']?.post?.requestBody).toEqual({
      description: 'Body',
      required: false,
      content: { 'application/x-www-form-urlencoded': { schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } } }
    })
    expect(doc.paths['/c']?.post?.requestBody?.required).toBe(false)
    expect(doc.paths['/c']?.post?.responses['422']).toEqual({ description: 'Custom' })

    const off = build([entry(required)], { errorResponses: false }).doc
    expect(off.paths['/a']?.post?.responses).toEqual({ '200': { description: 'Successful response' } })
    expect(off.components).toBeUndefined()
  })

  test('the documented 422 matches what the core sends', async () => {
    const route = new Method({ path: '/v', methods: ['post'], schema: z.object({ name: z.string() }) }).handler(ok)
    const { app } = await makeApp(undefined, [route])
    const response = await fetchApp(app, '/v', 'POST')
    expect(response.status).toBe(422)
    const body = await response.json() as { error: string, code: string, message: string, details: { issues: unknown } }
    const { properties, required } = OpenApiBuilder.ERROR_BODY
    for (const key of required ?? []) expect(body).toHaveProperty(key)
    expect(Object.keys(body).every((key) => key in (properties ?? {}))).toBe(true)
    expect(Array.isArray(body.details.issues)).toBe(true)
  })

  test('GET bodies: documented (with a warning) when explicit, skipped for `all` expansion', () => {
    const schema = z.object({ q: z.string() })
    const explicit = new Method({ path: '/search', methods: ['get'], schema }).handler(ok)
    const all = new Method({ path: '/any', methods: ['all'], schema }).handler(ok)
    const { doc, warnings } = build([entry(explicit), entry(all)])
    expect(doc.paths['/search']?.get?.requestBody?.content['application/json']?.schema).toEqual({
      type: 'object', properties: { q: { type: 'string' } }, required: ['q']
    })
    expect(doc.paths['/any']?.get?.requestBody).toBeUndefined()
    expect(doc.paths['/any']?.head?.requestBody).toBeUndefined()
    expect(doc.paths['/any']?.post?.requestBody?.required).toBe(true)
    expect(doc.paths['/any']?.get?.responses['422']).toBeDefined()
    expect(warnings).toEqual(['Request body documented on GET/HEAD: browsers (Fetch) cannot send it'])
  })

  test('multipart routes (extension data shape)', () => {
    const withSchema = RouteInspector.extend(new Method({ path: '/up', methods: ['post'], schema: z.object({ title: z.string() }) }), { multipart: { avatar: { required: true }, title: { required: true } } })
      .handler(ok)
    const withoutSchema = RouteInspector.extend(new Method({ path: '/docs-up', methods: ['post'] }), { multipart: { docs: { multiple: true } } })
      .handler(ok)
    const requiredOnly = RouteInspector.extend(new Method({ path: '/req-up', methods: ['post'] }), { multipart: { file: { required: true } } }).handler(ok)
    const { doc } = build([entry(withSchema), entry(withoutSchema), entry(requiredOnly)])
    const file = { type: 'string', contentMediaType: 'application/octet-stream' }
    expect(doc.paths['/up']?.post?.requestBody).toEqual({
      required: true,
      content: { 'multipart/form-data': { schema: { type: 'object', properties: { title: file, avatar: file }, required: ['title', 'avatar'] } } }
    })
    expect(doc.paths['/docs-up']?.post?.requestBody).toEqual({
      required: false,
      content: { 'multipart/form-data': { schema: { type: 'object', properties: { docs: { type: 'array', items: file } } } } }
    })
    expect(doc.paths['/req-up']?.post?.requestBody?.required).toBe(true)
  })

  test('multipart routes with the real @asterflow/multipart extension', () => {
    const route = new Method({ path: '/avatar', methods: ['post'] })
      .multipart({ avatar: { required: true, mimeTypes: ['image/png'], maxSize: 1024 }, extra: { multiple: true } })
      .handler(ok)
    const { doc } = build([entry(route)])
    const file = { type: 'string', contentMediaType: 'application/octet-stream' }
    expect(doc.paths['/avatar']?.post?.requestBody).toEqual({
      required: true,
      content: { 'multipart/form-data': { schema: { type: 'object', properties: { avatar: file, extra: { type: 'array', items: file } }, required: ['avatar'] } } }
    })
  })

  test('a shared object returned by convertSchema is not mutated', () => {
    const shared: JsonSchema = { type: 'object', properties: { title: { type: 'string' } } }
    const route = RouteInspector.extend(new Method({ path: '/up', methods: ['post'], schema: z.object({ title: z.string() }) }), { multipart: { avatar: { required: true } } })
      .handler(ok)
    const { doc } = build([entry(route)], { convertSchema: () => shared })
    expect(shared).toEqual({ type: 'object', properties: { title: { type: 'string' } } })
    expect(doc.paths['/up']?.post?.requestBody?.content['multipart/form-data']?.schema?.required).toEqual(['avatar'])
  })

  test('security', () => {
    const auth = new Middleware({ name: 'auth', onRun: ({ next }) => next({}) })
    const other = new Middleware({ name: 'other', onRun: ({ next }) => next({}) })
    const routes = [
      new Method({ path: '/global' }).handler(ok),
      new Method({ path: '/override' }).openapi({ security: [{ key: [] }] }).handler(ok),
      new Method({ path: '/public' }).openapi({ security: [] }).handler(ok),
      new Method({ path: '/mw', use: [auth, other] }).handler(ok),
      new Method({ path: '/unknown' }).openapi({ security: [{ missing: [] }] }).handler(ok)
    ].map((route) => entry(route))
    const log = logger()
    const doc = new OpenApiBuilder(OpenApiOptions.resolve({
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer' }, key: { type: 'apiKey', name: 'x-key', in: 'header' } },
      security: [{ bearer: [] }, { nope: [] }],
      middlewareSecurity: { auth: [{ bearer: ['admin'] }] }
    }), log).build(routes)
    expect(doc.paths['/global']?.get?.security).toBeUndefined()
    expect(doc.paths['/override']?.get?.security).toEqual([{ key: [] }])
    expect(doc.paths['/public']?.get?.security).toEqual([])
    expect(doc.paths['/mw']?.get?.security).toEqual([{ bearer: ['admin'] }])
    expect(doc.paths['/unknown']?.get?.security).toEqual([{ missing: [] }])
    expect(log.warnings).toEqual([
      'OpenAPI security requirement references an undeclared scheme',
      'OpenAPI security requirement references an undeclared scheme'
    ])
  })
})

describe('package surface', () => {
  test('only the plugin is a value export: the builder, the converter and the page are internal', () => {
    expect(Object.keys(publicApi).sort()).toEqual(['default', 'openapiPlugin'])
  })
})

describe('OpenApiBuilder: paths and ids', () => {
  test('every documented path answers: none of them is a 404', async () => {
    const templates = ['/a/:~x', '/b/[~x]', '/c/[[...x]]', '/d/:id.number', '/e/[...rest]', '/f/*', '/g']
    const { app } = await makeApp({}, templates.map((path) => new Method({ path }).handler(ok)))
    const documented = Object.keys(app.openapi.document().paths)
    expect(documented).toEqual(['/a/{x}', '/b/{x}', '/c', '/c/{x}', '/d/{id}', '/e/{rest}', '/f/{wildcard}', '/g'])
    for (const path of documented) {
      expect([path, (await fetchApp(app, path.replace(/\{\w+\}/g, '1'))).status]).toEqual([path, 200])
    }
  })

  test('all expansion does not overwrite explicit methods', () => {
    const explicit = new Method({ path: '/x', methods: ['post'], name: 'explicit' }).handler(ok)
    const all = new Method({ path: '/x', methods: ['all'], name: 'all' }).handler(ok)
    const later = new Method({ path: '/x', methods: ['get'], name: 'later' }).handler(ok)
    const { doc, warnings } = build([entry(explicit), entry(all), entry(later)])
    const item = doc.paths['/x'] ?? {}
    expect(Object.keys(item).sort()).toEqual(['delete', 'get', 'head', 'options', 'patch', 'post', 'put'])
    expect(item.post?.summary).toBe('explicit')
    expect(item.get?.summary).toBe('later')
    expect(item.get?.operationId).toBe('getX')
    expect(item.put?.summary).toBe('all')
    expect(warnings).toEqual([])

    const mixed = new Method({ path: '/y', methods: ['get', 'all'] }).handler(ok)
    expect(Object.keys(build([entry(mixed)]).doc.paths['/y'] ?? {})).toHaveLength(7)
  })

  test('two `all` routes on the same path: the last wins for every verb', () => {
    const first = new Method({ path: '/z', methods: ['all'], name: 'first' }).handler(ok)
    const second = new Method({ path: '/z', methods: ['all'], name: 'second' }).handler(ok)
    const { doc, warnings, details } = build([entry(first), entry(second)])
    const item = doc.paths['/z'] ?? {}
    expect(Object.values(item).map((operation) => operation?.summary)).toEqual(Array(7).fill('second'))
    expect(item.get?.operationId).toBe('getZ')
    expect(warnings).toEqual(Array(7).fill('Duplicate OpenAPI operation; the last route wins'))
    expect(details.map((detail) => detail.Method)).toEqual(['GET', 'PUT', 'POST', 'DELETE', 'OPTIONS', 'HEAD', 'PATCH'])
  })

  test('duplicate method on the same path: last wins with a warning and keeps the base operationId', () => {
    const a = new Method({ path: '/d', name: 'first' }).handler(ok)
    const b = new Method({ path: '/d', name: 'second' }).handler(ok)
    const { doc, warnings } = build([entry(a), entry(b)])
    expect(doc.paths['/d']?.get?.summary).toBe('second')
    expect(doc.paths['/d']?.get?.operationId).toBe('getD')
    expect(warnings).toEqual(['Duplicate OpenAPI operation; the last route wins'])
  })

  test('reserved paths drop only GET/HEAD', () => {
    const route = new Method({ path: '/docs', methods: ['all'] }).handler(ok)
    const { doc, warnings } = build([entry(route)], {}, ['/docs'])
    expect(Object.keys(doc.paths['/docs'] ?? {})).toEqual(['put', 'post', 'delete', 'options', 'patch'])
    expect(warnings).toEqual([
      'Route shadowed by the OpenAPI endpoint; omitted from the document',
      'Route shadowed by the OpenAPI endpoint; omitted from the document'
    ])
  })

  test('same skeleton with different names is merged', () => {
    const a = new Method({ path: '/u/:id' }).handler(ok)
    const b = new Method({ path: '/u/[name]', methods: ['delete'] }).handler(ok)
    const { doc, warnings } = build([entry(a), entry(b)])
    expect(Object.keys(doc.paths)).toEqual(['/u/{id}'])
    expect(doc.paths['/u/{id}']?.delete?.parameters).toEqual([{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }])
    expect(warnings).toEqual(['OpenAPI paths with the same shape were merged'])
  })

  test('operationIds: generation, optional catch-all variants and duplicates', () => {
    const routes = [
      new Method({ path: '/' }).handler(ok),
      new Method({ path: '/u/:id/[[...x]]' }).handler(ok),
      new Method({ path: '/pet-store/[...rest]' }).handler(ok),
      new Method({ path: '/a' }).openapi({ operationId: 'same' }).handler(ok),
      new Method({ path: '/b' }).openapi({ operationId: 'same' }).handler(ok),
      new Method({ path: '/c/[[...o]]' }).openapi({ operationId: 'opt' }).handler(ok)
    ].map((route) => entry(route))
    const { doc, warnings } = build(routes)
    expect(doc.paths['/']?.get?.operationId).toBe('getRoot')
    expect(doc.paths['/u/{id}']?.get?.operationId).toBe('getUById')
    expect(doc.paths['/u/{id}/{x}']?.get?.operationId).toBe('getUByIdAndX')
    expect(doc.paths['/pet-store/{rest}']?.get?.operationId).toBe('getPetStoreByRest')
    expect(doc.paths['/a']?.get?.operationId).toBe('same')
    expect(doc.paths['/b']?.get?.operationId).toBe('same2')
    expect(doc.paths['/c']?.get?.operationId).toBe('opt')
    expect(doc.paths['/c/{o}']?.get?.operationId).toBe('opt2')
    expect(warnings).toEqual(['Duplicate operationId; a numeric suffix was added'])
    expect(OpenApiBuilder.operationIdFor('post', '/a/{b}/c')).toBe('postAByBC')
  })

  test('routers and middleware base paths through a real app', async () => {
    const router = new Router({ path: '/api' })
    router.path('/users/:id.number').handler(ok)
    router.path('/health').openapi({ tags: ['ops'] }).handler(ok)
    const { app } = await makeApp({ tags: [{ name: 'ops' }] })
    app.controller(router)
    app.middleware({ basePath: '/v1', controllers: [new Method({ path: '/y/:id', methods: ['delete'] }).handler(ok)] })
    const doc = await docOf(app)
    expect(Object.keys(doc.paths)).toEqual(['/api/users/{id}', '/api/health', '/v1/y/{id}'])
    expect(doc.paths['/api/users/{id}']?.get?.parameters).toEqual([{ name: 'id', in: 'path', required: true, schema: { type: 'number' } }])
    expect(doc.paths['/api/health']?.get?.tags).toEqual(['ops'])
    expect(doc.paths['/v1/y/{id}']?.delete?.operationId).toBe('deleteV1YById')
    expect(doc.paths['/v1/y/{id}']?.delete?.parameters).toEqual([{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }])
  })

  test('recursive schemas and conversion warnings through a real app', async () => {
    interface Tree { children: Tree[] }
    const TreeSchema: z.ZodType<Tree> = z.lazy(() => z.object({ children: z.array(TreeSchema) }))
    const { app, warn } = await makeApp(undefined, [
      new Method({ path: '/tree', methods: ['post'], schema: TreeSchema }).handler(ok),
      new Method({ path: '/fn', methods: ['post'], schema: z.function() as never }).handler(ok)
    ])
    const doc = await docOf(app)
    expect(doc.components?.schemas?.Lazy1).toEqual({
      type: 'object',
      properties: { children: { type: 'array', items: { $ref: '#/components/schemas/Lazy1' } } },
      required: ['children']
    })
    expect(warn).toHaveBeenCalledWith('OpenAPI schema conversion', { Reason: 'Unsupported zod type: ZodFunction' })
  })

  test('a schema that throws on undefined does not break the document', async () => {
    const preprocess = z.object({ name: z.preprocess((value) => (value as string).trim(), z.string()) })
    const { app, warn } = await makeApp(undefined, [new Method({ path: '/p', methods: ['post'], schema: preprocess }).handler(ok)])
    const response = await fetchApp(app, '/openapi.json')
    expect(response.status).toBe(200)
    const doc = await response.json() as OpenAPIObject
    expect(doc.paths['/p']?.post?.requestBody?.content['application/json']?.schema).toEqual({
      type: 'object', properties: { name: { type: 'string' } }, required: ['name']
    })
    expect(warn).toHaveBeenCalledWith('OpenAPI schema conversion', {
      Reason: 'Could not determine whether a schema is optional (it threw on `undefined`); assumed required'
    })
  })

  test('custom convertSchema hook is used', () => {
    const route = new Method({ path: '/h', methods: ['post'], schema: z.string() }).handler(ok)
    const { doc } = build([entry(route)], { convertSchema: () => ({ type: 'string', title: 'Hooked' }) })
    expect(doc.paths['/h']?.post?.requestBody?.content['application/json']?.schema).toEqual({ type: 'string', title: 'Hooked' })
  })
})

describe('ScalarPage and OpenApiOptions helpers', () => {
  test('escaping and path normalization', () => {
    expect(ScalarPage.escapeHtml('<a href="x">&\'')).toBe('&#60;a href=&#34;x&#34;&#62;&#38;&#39;')
    expect(ScalarPage.escapeJson({ a: '</script>\u2028&' })).toBe('{"a":"\\u003c/script\\u003e\\u2028\\u0026"}')
    expect(OpenApiOptions.normalizePath('/')).toBe('/')
    expect(OpenApiOptions.normalizePath('docs/')).toBe('/docs')
    const resolved = OpenApiOptions.resolve({})
    resolved.info.title = 'changed'
    expect(OpenApiOptions.resolve({}).info.title).toBe('AsterFlow API')
    expect(resolved.docs.integrity).toBe(OpenApiOptions.SCALAR_INTEGRITY)
    expect(OpenApiOptions.resolve({ docs: { cdn: 'https://x/s.js' } }).docs.integrity).toBe(false)
    expect(OpenApiOptions.resolve({ docs: { integrity: false } }).docs.integrity).toBe(false)
  })
})

// ---------- automatic documentation (no `.openapi()`) ----------

describe('openapi plugin: every route documented without .openapi()', () => {
  const ok = () => new AsterResponse().send('ok')
  /** Route in the new style, with the path coming from outside (as `@asterflow/fs` does). */
  function mounted<R extends Method<MethodProps>>(route: R, path: string): R {
    RouteInspector.mount(route, path)
    return route
  }

  test('path, verb, path params, body, security and CSRF header are inferred', async () => {
    const user = mounted(new Method().type(Method.POST).jwt({ scopes: ['users:write'] }).csrf({}).schema(z.object({ name: z.string() })).handler(ok), '/users/[id]')
    const list = mounted(new Method().type(Method.GET).handler(ok), '/users')
    const app = newApp()
      .use(jwtPlugin, { secret: 'a'.repeat(32) })
      .use(csrfPlugin, { secrets: ['b'.repeat(32)] })
      .use(openapiPlugin, {})
      .controller(user)
      .controller(list)
    await listen(app)
    const doc = await docOf(app)

    const post = doc.paths['/users/{id}']?.post
    expect(post?.parameters?.find((parameter) => parameter.in === 'path')?.name).toBe('id')
    expect(post?.parameters?.find((parameter) => parameter.in === 'header')?.name).toBe('X-CSRF-Token')
    expect(post?.requestBody?.content['application/json']?.schema).toEqual({ type: 'object', properties: { name: { type: 'string' } }, required: ['name'] })
    expect(post?.security).toEqual([{ bearerAuth: ['users:write'] }])
    expect(doc.components?.securitySchemes?.bearerAuth).toEqual({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' })
    expect(doc.paths['/users']?.get?.operationId).toBe('getUsers')
    expect(doc.paths['/users']?.get?.security).toBeUndefined()
  })

  test('.openapi() only enriches; hide removes; explicit security wins', () => {
    const route = new Method({ path: '/a', methods: ['get'] }).jwt().openapi({ summary: 'A', tags: ['x'] }).handler(ok)
    const open = new Method({ path: '/b', methods: ['get'] }).jwt().openapi({ security: [] }).handler(ok)
    const hidden = new Method({ path: '/c', methods: ['get'] }).openapi({ hide: true }).handler(ok)
    const { doc } = build([entry(route), entry(open), entry(hidden)])
    expect(doc.paths['/a']?.get).toMatchObject({ summary: 'A', tags: ['x'], security: [{ bearerAuth: [] }] })
    expect(doc.paths['/b']?.get?.security).toEqual([])
    expect(doc.paths['/c']).toBeUndefined()
  })

  test('auth strategies, optional guards, declared schemes, csrf(false) and autoSecurity: false', () => {
    const auth = (options: object) => RouteInspector.extend(new Method({ path: '/auth', methods: ['post'] }), { auth: options, csrf: { header: 'X-Token' } }).handler(ok)
    const schemes = { session: { type: 'apiKey', in: 'cookie', name: 'sid' }, bearerAuth: { type: 'http', scheme: 'bearer' } } as const
    const both = RouteInspector.extend(new Method({ path: '/both', methods: ['get'] }), { jwt: { optional: true }, auth: {}, csrf: false }).handler(ok)
    const { doc } = build([entry(auth({ strategies: ['session', 'unknown'], scopes: ['s'] })), entry(both)], { securitySchemes: { ...schemes } })
    expect(doc.paths['/auth']?.post?.security).toEqual([{ session: ['s'] }])
    expect(doc.paths['/auth']?.post?.parameters?.[0]?.name).toBe('X-Token')
    expect(doc.paths['/both']?.get?.security).toEqual([{ bearerAuth: [] }, {}])
    expect(doc.paths['/both']?.get?.parameters).toBeUndefined()
    expect(doc.components?.securitySchemes?.bearerAuth).toEqual({ type: 'http', scheme: 'bearer' })

    const off = build([entry(auth({}))], { autoSecurity: false }).doc
    expect(off.paths['/auth']?.post?.security).toBeUndefined()
    expect(off.paths['/auth']?.post?.parameters).toBeUndefined()
    expect(off.components).toBeUndefined()
  })
})
