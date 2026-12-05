import { describe, expect, test } from 'bun:test'
import { AsterFlow } from '../../../core/src/index'
import { Method } from '../../../packages/router/src/index'

const route = (path: string) => new Method({ path }).handler(({ response }) => response.send(path))

describe('paths refused at registration', () => {
  for (const [dynamic, anything] of [['/files/:name', '/files/*'], ['/files/:name', '/files/[...path]']] as const) {
    test(`${dynamic} and ${anything} conflict, in any order, and the message names both full paths`, () => {
      for (const [first, second] of [[dynamic, anything], [anything, dynamic]] as const) {
        const app = new AsterFlow().group({ basePath: '/api', controllers: [route(first)] })
        const add = () => app.group({ basePath: '/api', controllers: [route(second)] })
        expect(add).toThrow(`"/api${first}"`)
        expect(add).toThrow(`"/api${second}"`)
        expect(app.routes.list()).toHaveLength(1)
      }
    })
  }

  test('a mistake in the path grammar is reported with the path', () => {
    expect(() => new AsterFlow().controller(route('/users/:id.nubmer'))).toThrow('Invalid route path "/users/:id.nubmer": Unknown type annotation \'nubmer\'')
    expect(() => new AsterFlow().controller(route('/users/:id.number=abc'))).toThrow('Invalid route path "/users/:id.number=abc"')
  })
})

test('a dynamic route is still reached when a longer sibling starts with the same segments', () => {
  const app = new AsterFlow().controller(route('/users/:id')).controller(route('/users/admin/:section'))
  expect(app.routes.match('GET', '/users/admin')?.params).toEqual({ id: 'admin' })
  expect(app.routes.match('GET', '/users/admin/logs')?.params).toEqual({ section: 'logs' })
})
