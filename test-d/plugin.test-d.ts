import { AsterFlow } from 'asterflow'
import {
  Plugin,
  type InferConfigArgument,
  type InferPluginContext,
  type InferPluginExtension,
  type InferPluginProps,
  type ResolvedPlugin
} from '@asterflow/plugin'
import { describe, expect, test } from 'tstyche'

const plugin = Plugin.create({ name: 'demo' })
  .config({ base: 1 })
  .decorate('creator', 'me')
  .derive('double', (context) => context.base * 2)
  .extends(({ context }) => ({ hello: () => context.double }))

describe('Plugin types', () => {
  test('context merges config, decorate and derive', () => {
    type Context = InferPluginContext<typeof plugin>

    expect<Context['base']>().type.toBe<number>()
    expect<Context['creator']>().type.toBe<string>()
    expect<Context['double']>().type.toBe<number>()
  })

  test('config argument makes defaults optional', () => {
    type Config = InferConfigArgument<typeof plugin>

    expect<Config['base']>().type.toBe<number | undefined>()
  })

  test('extension is preserved', () => {
    type Extension = InferPluginExtension<typeof plugin>

    expect<Extension['hello']>().type.toBe<() => number>()
  })

  test('ResolvedPlugin exposes name and context', () => {
    type Resolved = ResolvedPlugin<InferPluginProps<typeof plugin>>

    expect<Resolved['name']>().type.toBe<'demo'>()
    expect<Resolved['context']['base']>().type.toBe<number>()
  })

  test('use adds the extension to AsterFlow', () => {
    const app = new AsterFlow().use(plugin)

    expect(app.hello()).type.toBe<number>()
  })
})

import type { RouteEntry } from 'asterflow'
import type { Method, MethodProps } from '@asterflow/router'
import type { Request } from '@asterflow/request'
import type { AsterResponse } from '@asterflow/response'
import { Runtime } from '@asterflow/adapter'

describe('Plugin hooks', () => {
  test('onRequest args are typed', () => {
    Plugin.create({ name: 'hooks' }).on('onRequest', ({ request, response, router }) => {
      expect(request).type.toBeAssignableTo<Request<Runtime>>()
      expect(response).type.toBeAssignableTo<AsterResponse>()
      expect(router).type.toBe<RouteEntry<string, Method<MethodProps>> | undefined>()
    })
  })

  test('request hooks receive the typed plugin context', () => {
    Plugin.create({ name: 'ctx' }).config({ base: 1 }).decorate('label', 'x').on('onRequest', ({ context }) => {
      expect(context.base).type.toBe<number>()
      expect(context.label).type.toBe<string>()
    })
  })
})
