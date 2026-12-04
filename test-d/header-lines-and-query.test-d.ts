import { AsterFlow } from 'asterflow'
import type { UpgradeRegistry } from '@asterflow/adapter'
import type { Mixin } from '@asterflow/plugin'
import { AsterRequest } from '@asterflow/request'
import { AsterResponse } from '@asterflow/response'
import type { Match } from '@asterflow/router'
import { describe, expect, test } from 'tstyche'

declare const request: AsterRequest
declare const registry: UpgradeRegistry
declare const mixin: Mixin

describe('Round 2 core APIs', () => {
  test('appendHeader/appendCookie chain and getHeaderLines', () => {
    const response = new AsterResponse().appendHeader('Set-Cookie', 'a=1').appendCookie('a=2')
    expect(response).type.toBe<AsterResponse>()
    expect(response.getHeaderLines('set-cookie')).type.toBe<string[]>()
  })

  test('routes.match returns a Match or undefined', () => {
    const app = new AsterFlow()
    expect(app.routes.match('GET', '/')).type.toBe<Match | undefined>()
    expect(app.routes.match('GET', '/')!.params).type.toBe<Record<string, unknown>>()
  })

  test('request query accessors and signal', () => {
    expect(request.getQuery('a')).type.toBe<string | undefined>()
    expect(request.getQueryAll('a')).type.toBe<string[]>()
    expect(request.getSearch()).type.toBe<string>()
    expect(request.getPath()).type.toBe<string>()
    expect(request.signal).type.toBe<AbortSignal>()
  })

  test('UpgradeRegistry replace/clear and Mixin.once', () => {
    expect(registry.replaceBunWebSocket({ message() {} })).type.toBe<void>()
    expect(registry.clearBunWebSocket()).type.toBe<void>()
    expect(mixin.once).type.toBe<boolean>()
  })
})
