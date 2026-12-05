import { describe, expect, test } from 'bun:test'
import type { ServerResponse } from 'http'
import { AsterResponse, type DefaultHeader, type OutgoingBody } from '../../../packages/response/src'
import { Compressor } from '../../../plugins/compression/src/index'
import { request as createBunRequest } from '../../../core/src/runtime/bun'

/** Minimal `ServerResponse` that records `writeHead`. */
function fakeOutput(method = 'GET', existingCookie?: string | string[]) {
  const written: { status?: number, headers?: Record<string, unknown>, body?: unknown } = {}
  const output = {
    req: { method },
    getHeader: (name: string) => (name === 'set-cookie' ? existingCookie : undefined),
    writeHead: (status: number, headers: Record<string, unknown>) => {
      written.status = status
      written.headers = headers
    },
    end: (body?: unknown) => {
      written.body = body
    }
  }
  return { output: output as unknown as ServerResponse, written }
}

/** Response with fixed default headers, as a plugin hook would supply. */
class DefaultsResponse extends AsterResponse {
  static pairs: readonly DefaultHeader[] = [['x-default', 'd'], ['x-frame-options', 'DENY'], ['x-powered-by', null]]
  seen: OutgoingBody | undefined
  protected override defaultHeaders(body: OutgoingBody): readonly DefaultHeader[] {
    this.seen = body
    return DefaultsResponse.pairs
  }
}

describe('AsterResponse header record', () => {
  test('setHeaders sets every entry, in order, like setHeader', () => {
    const response: AsterResponse = new AsterResponse().setHeaders({ 'X-A': '1', 'Cache-Control': 'no-store' }).setHeaders({ 'X-A': '2' })
    expect(response.context.header).toEqual({ 'X-A': '2', 'Cache-Control': 'no-store' })
    const headers = response.serialize().headers
    expect(headers.get('x-a')).toBe('2')
    expect(headers.get('cache-control')).toBe('no-store')
  })

  test('a context passed to the constructor is copied on the first write', () => {
    const context = { header: { 'X-Old': '1' }, cookies: {} }
    const response: AsterResponse = new AsterResponse({ context }).setHeader('X-New', '2')
    response.removeHeader('x-old')
    expect(context).toEqual({ header: { 'X-Old': '1' }, cookies: {} })
    expect(response.context.header).toEqual({ 'X-New': '2' })
  })

  test('a context replaced from outside is copied again before mutation', () => {
    const response: AsterResponse = new AsterResponse().setHeader('X-A', '1')
    const replaced = { header: { 'X-B': '2' }, cookies: {} }
    response.context = replaced
    response.setHeader('X-C', '3')
    expect(replaced.header).toEqual({ 'X-B': '2' })
    expect(response.context.header).toEqual({ 'X-B': '2', 'X-C': '3' })
  })

  test('removeHeader removes every casing and is a no-op when absent', () => {
    const response: AsterResponse = new AsterResponse().setHeader('x-a', '1').setHeader('X-A', '2').setHeader('X-B', '3')
    const before = response.context
    response.removeHeader('X-Missing')
    expect(response.context).toBe(before)
    response.removeHeader('X-a')
    expect(response.context.header).toEqual({ 'X-B': '3' })
    expect(response.getHeader('x-b')).toBe('3')
  })

  test('a later casing replaces an earlier one and appended lines join with a comma', () => {
    const response = new AsterResponse().setHeader('x-a', '1').setHeader('X-A', '2').appendHeader('Vary', 'Origin').appendHeader('vary', 'Accept')
    const headers = response.success('ok').serialize().headers
    expect(headers.get('x-a')).toBe('2')
    expect(headers.get('vary')).toBe('Origin, Accept')
  })

  test('assigning outgoing.headers replaces what the transports send', () => {
    const response = new AsterResponse().setHeader('X-A', '1').success('ok')
    const outgoing = response.serialize()
    outgoing.headers = new Headers({ 'x-b': '2' })
    expect(outgoing.headers.get('x-b')).toBe('2')
    expect(outgoing.headers.has('x-a')).toBe(false)
  })

  test('toServerResponse writes the record directly, cookies as a list after existing ones', () => {
    const { output, written } = fakeOutput('GET', 'pre=1')
    new AsterResponse().setHeader('X-A', '1').setCookie('a', 'b').appendCookie('c=d; Path=/').success('ok').toServerResponse(output)
    expect(written.status).toBe(200)
    expect(written.headers).toMatchObject({ 'x-a': '1', 'content-type': 'text/plain', 'set-cookie': ['pre=1', 'a=b', 'c=d; Path=/'] })
    expect(written.body).toBe('ok')
  })

  test('toServerResponse uses the Headers object once a mixin read it', () => {
    class Reader extends AsterResponse {
      override serialize() {
        const outgoing = super.serialize()
        outgoing.headers.set('x-mixin', 'yes')
        outgoing.headers.append('set-cookie', 'm=1')
        return outgoing
      }
    }
    const { output, written } = fakeOutput()
    new Reader().setCookie('a', 'b').success('ok').toServerResponse(output)
    expect(written.headers).toMatchObject({ 'x-mixin': 'yes', 'set-cookie': ['a=b', 'm=1'] })
  })

  test('a spread copy of the outgoing response keeps its headers', () => {
    class Spreader extends AsterResponse {
      override serialize() {
        const outgoing = super.serialize()
        return { ...outgoing, body: 'changed' }
      }
    }
    const { output, written } = fakeOutput()
    new Spreader().setHeader('X-A', '1').success('ok').toServerResponse(output)
    expect(written.headers).toMatchObject({ 'x-a': '1' })
    expect(written.headers?.['set-cookie']).toBeUndefined()
    expect(written.body).toBe('changed')
  })

  test('a plain copy returned by a mixin works on the web transport and in the compressor', async () => {
    class Rebuilder extends AsterResponse {
      override serialize() {
        const { status, headers, body } = super.serialize()
        return { status, headers, body }
      }
    }
    const response = new Rebuilder().setHeader('X-A', '1').setCookie('a', 'b').success('ok')
    expect(new Compressor().process(createBunRequest(new Request('http://t/x', { headers: { 'accept-encoding': 'gzip' } })), response)).toBeUndefined()
    const web = response.toResponse()
    expect(web.headers.get('x-a')).toBe('1')
    expect(web.headers.get('vary')).toBe('Accept-Encoding')
    expect(web.headers.getSetCookie()).toEqual(['a=b'])
    expect(await web.text()).toBe('ok')
    expect(response.toResponse({ method: 'HEAD' }).headers.get('content-length')).toBe('2')
  })

  test('HEAD on Node sets Content-Length in the record', () => {
    const { output, written } = fakeOutput('HEAD')
    new AsterResponse().success('héllo').toServerResponse(output)
    expect(written.headers).toMatchObject({ 'content-length': String(Buffer.byteLength('héllo')) })
    expect(written.body).toBeUndefined()
  })

  test('toResponse sends cookies as separate lines without a Headers round trip', async () => {
    const response = new AsterResponse().setCookie('a', 'b').appendCookie('c=d').setHeader('X-A', '1').success('ok').toResponse()
    expect(response.headers.getSetCookie()).toEqual(['a=b', 'c=d'])
    expect(response.headers.get('x-a')).toBe('1')
    expect(await response.text()).toBe('ok')
  })

  describe('defaultHeaders hook', () => {
    test('adds absent headers, keeps handler-set ones and removes null ones', () => {
      const response = new DefaultsResponse()
      response.setHeader('X-Frame-Options', 'SAMEORIGIN').setHeader('X-Powered-By', 'me').success({ ok: 1 })
      const headers = response.serialize().headers
      expect(headers.get('x-default')).toBe('d')
      expect(headers.get('x-frame-options')).toBe('SAMEORIGIN')
      expect(headers.has('x-powered-by')).toBe(false)
      expect(response.seen).toBe('{"ok":1}')
    })

    test('appended lines also win over defaults', () => {
      const headers = new DefaultsResponse().appendHeader('X-Default', 'mine').success('ok').serialize().headers
      expect(headers.get('x-default')).toBe('mine')
    })

    test('defaults reach HEAD and null-body responses', () => {
      const head = new DefaultsResponse().success('ok').asHead().toResponse()
      expect(head.headers.get('x-default')).toBe('d')
      expect(head.headers.get('content-length')).toBe('2')
      const empty = new DefaultsResponse().noContent().toResponse()
      expect(empty.headers.get('x-default')).toBe('d')
      expect(empty.headers.has('content-type')).toBe(false)
    })
  })
})
