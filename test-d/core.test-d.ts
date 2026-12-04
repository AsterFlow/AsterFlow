/* eslint-disable @typescript-eslint/no-unused-vars -- values used only by tstyche */

import { Adapter, Runtime } from '@asterflow/adapter'
import { Method, type PropsOf, type RouteEntry } from '@asterflow/router'
import {
  AsterFlow,
  type AnyAsterflow,
  type AsterFlowOptions,
  type BuildRoutesContext,
  type CombinePaths,
  type DefaultAsterFlowDef,
  type ExtendedAsterflow,
  type InferPath,
  type InferRoutesContext
} from 'asterflow'
import { describe, expect, test } from 'tstyche'

const driver = new Adapter({ runtime: Runtime.Node, listen: () => {} })
const route = new Method({
  path: '/users',
  methods: ['get', 'post']
}).handler(({ response }) => response.success({ ok: true }))

describe('AsterFlow types', () => {
  test('constructor accepts AsterFlowOptions', () => {
    const options: AsterFlowOptions<typeof driver> = { driver }
    const app = new AsterFlow(options)

    expect(options.driver).type.toBe<typeof driver | undefined>()
    expect(app).type.toBeAssignableTo<AnyAsterflow>()
    expect(app).type.toBeAssignableTo<ExtendedAsterflow<typeof app>>()
  })

  test('path helpers normalize paths', () => {
    expect<CombinePaths<'/api', '/users'>>().type.toBe<'/api/users'>()
    expect<InferPath<typeof route>>().type.toBe<'/users'>()
  })

  test('BuildRoutesContext keeps paths and methods', () => {
    type Context = BuildRoutesContext<'/v1', [typeof route]>
    type Entry = Context['/v1/users']

    expect<Entry['path']>().type.toBe<'/v1/users'>()
    expect<Entry['methods']>().type.toBe<readonly ['get', 'post']>()
  })

  test('RouteEntry keeps route, methods and url', () => {
    type Entry = RouteEntry<'/users', typeof route>

    expect<Entry['path']>().type.toBe<'/users'>()
    expect<Entry['methods']>().type.toBe<readonly ['get', 'post']>()
    expect<Entry['url']['input']>().type.toBe<'/users'>()
    expect<PropsOf<Entry['route']>>().type.toBe<PropsOf<typeof route>>()
  })
})


describe('Routes and plugin context types', () => {
  test('default Routes has an empty context', () => {
    expect<InferRoutesContext<DefaultAsterFlowDef['routes']>>().type.toBe<{}>()
  })
})
