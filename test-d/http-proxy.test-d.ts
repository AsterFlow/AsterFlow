import { Method, type RouteExtensions } from '@asterflow/router'
import type { AsterResponse } from '@asterflow/response'
import * as proxyModule from '@asterflow/http-proxy'
import {
  ProxyError,
  ProxyErrorCodes,
  httpProxyPlugin,
  type HttpProxyConfig,
  type ProxyContext,
  type ProxyErrorCode,
  type ProxyOptions,
  type ProxyRequest,
  type ProxyTarget
} from '@asterflow/http-proxy'
import { describe, expect, test } from 'tstyche'

describe('http-proxy types', () => {
  test('Method.proxy accepts a string, URL, function or ProxyTarget', () => {
    expect(new Method({ path: '/a' }).proxy('http://u')).type.not.toRaiseError()
    expect(new Method({ path: '/a' }).proxy(new URL('http://u'))).type.not.toRaiseError()
    expect(new Method({ path: '/a' }).proxy((request) => `http://${request.getHeaders().host}`)).type.not.toRaiseError()
    expect(new Method({ path: '/a' }).proxy({ target: 'http://u', changeOrigin: true, rewrite: { '^/a': '/b' } })).type.not.toRaiseError()
    expect(new Method({ path: '/a' }).proxy).type.not.toBeCallableWith({ target: 1 })
  })

  test('builder style and hidden internals', () => {
    expect(new Method().type([Method.GET, Method.POST]).proxy('http://u')).type.not.toRaiseError()
    expect(new Method().type(Method.POST).proxy('http://u').handler(({ response }) => response.success({}))).type.not.toRaiseError()
    const route = new Method().proxy('http://u')
    expect(route).type.toHaveProperty('proxy')
    expect(route).type.toHaveProperty('handler')
    expect(route).type.toHaveProperty('use')
    expect(route).type.not.toHaveProperty('extensions')
    expect(route).type.not.toHaveProperty('methods')
    expect(route).type.not.toHaveProperty('path')
    expect(route).type.not.toHaveProperty('middlewares')
    expect(route).type.not.toHaveProperty('getHandler')
    expect(route).type.not.toHaveProperty('getSchema')
    expect(route).type.not.toHaveProperty('mount')
    expect(route).type.not.toHaveProperty('extend')
    expect(route).type.not.toHaveProperty('definition')
    expect<keyof typeof route>().type.toBeAssignableFrom<'proxy'>()
    expect<keyof typeof route>().type.not.toBeAssignableFrom<'extensions'>()
  })

  test('route extension and config typing', () => {
    expect<RouteExtensions['proxy']>().type.toBe<ProxyTarget | undefined>()
    expect<HttpProxyConfig>().type.toBeAssignableFrom({ routes: { '/api': 'http://u', '/b': { target: 'http://b', timeout: 10 } } })
    expect<HttpProxyConfig>().type.not.toBeAssignableFrom({ routes: { '/api': 1 } })
    expect(httpProxyPlugin.name).type.toBe<'http-proxy'>()
  })

  test('errors', () => {
    expect(ProxyErrorCodes.BAD_GATEWAY).type.toBeAssignableTo<ProxyErrorCode>()
    expect(new ProxyError(502, 'PROXY_BAD_GATEWAY', 'x').toResponse).type.toBeCallableWith({} as AsterResponse)
    expect(ProxyError).type.toBeConstructableWith(500, 'PROXY_BODY_CONSUMED', 'x')
    expect(ProxyError).type.toBeConstructableWith(413, 'PAYLOAD_TOO_LARGE', 'x')
    expect(ProxyError).type.not.toBeConstructableWith(418, 'PROXY_BAD_GATEWAY', 'x')
  })

  test('public surface', () => {
    expect(proxyModule).type.not.toHaveProperty('HttpProxy')
    expect(proxyModule).type.not.toHaveProperty('ProxyRouter')
    expect(proxyModule).type.not.toHaveProperty('HopByHop')
    expect(proxyModule).type.not.toHaveProperty('ForwardedHeaders')
  })

  test('hook and option signatures', () => {
    type RequestHook = NonNullable<ProxyOptions['rewriteRequestHeaders']>
    type ResponseHook = NonNullable<ProxyOptions['rewriteResponseHeaders']>
    expect<Parameters<RequestHook>>().type.toBe<[headers: Headers, context: ProxyContext]>()
    expect<Parameters<ResponseHook>>().type.toBe<[headers: Headers, context: ProxyContext]>()
    expect<ReturnType<RequestHook>>().type.toBe<Headers | void>()
    expect<ReturnType<ResponseHook>>().type.toBe<Headers | void>()
    expect<ProxyContext['status']>().type.toBe<number | undefined>()
    expect<ProxyContext['url']>().type.toBe<URL>()
    expect<Awaited<ReturnType<ProxyRequest['getBody']>>>().type.toBe<unknown>()
    expect<ProxyOptions>().type.toBeAssignableFrom({ rewrite: (path: string, request: ProxyRequest) => `${path}${request.getMethod()}` })
    expect<ProxyOptions>().type.not.toBeAssignableFrom({ rewrite: (path: string) => path.length })
    expect<ProxyOptions>().type.toBeAssignableFrom({ allowedHosts: ['a.test'], allowAnyHost: false, trustForwarded: true, timeout: 1, proxyTimeout: 2 })
    expect<ProxyOptions>().type.not.toBeAssignableFrom({ allowedHosts: 'a.test' })
    expect<ProxyOptions>().type.not.toBeAssignableFrom({ timeout: '1' })
    expect<ProxyOptions>().type.not.toBeAssignableFrom({ proxyTimeout: '1' })
  })
})
