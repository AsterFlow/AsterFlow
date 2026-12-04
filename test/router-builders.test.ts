import { describe, expect, test } from 'bun:test'
import { Method, MethodClass, Middleware, RouteInspector, Router, type AnyRouter } from '@asterflow/router'
import { z } from 'zod'

const guard = new Middleware({ name: 'guard', onRun: ({ next }) => next({ user: 1 }) })
const handlerOf = (route: AnyRouter) => (RouteInspector.inspect(route as Method)).handler as unknown
const one = () => 'one' as never
const two = () => 'two' as never

describe('immutable route builders', () => {
  test('every step returns a new route and leaves the previous one as it was', () => {
    const base = new Method({ path: '/a' })
    const steps = [base.type('post'), base.use(guard), base.schema(z.string()), base.query(z.object({})), base.params(z.object({})), base.handler(one), RouteInspector.extend(base, { tag: 1 })]
    expect(new Set([base, ...steps] as object[]).size).toBe(8)
    expect(RouteInspector.inspect(base)).toEqual({ path: '/a', name: undefined, methods: ['get'], middlewares: [], extensions: {}, handler: undefined, schema: undefined, query: undefined, params: undefined })
  })

  test('two handlers on the same base are two routes', () => {
    const base = new Method({ path: '/a' }).type('get')
    const first = base.handler(one)
    const second = base.handler(two)
    expect([handlerOf(first), handlerOf(second)]).toEqual([one, two])
  })

  test('extend merges the previous extensions into the new route only', () => {
    const base = RouteInspector.extend(new Method({ path: '/a' }), { a: 1 })
    const extended = RouteInspector.extend(base, { b: 2 })
    expect(RouteInspector.inspect(base).extensions).toEqual({ a: 1 })
    expect(RouteInspector.inspect(extended).extensions).toEqual({ a: 1, b: 2 })
    expect(() => RouteInspector.extend({} as MethodClass, {})).toThrow('Expected a route')
  })
})

describe('routes of a group', () => {
  test('a chain is one route: its last step', () => {
    const group = new Router({ path: '/users', use: [guard] })
    const route = group.path('/:id').type('post').schema(z.string()).handler(one)
    expect(RouteInspector.inspect(group).routes).toEqual([route])
    expect(RouteInspector.inspect(route)).toMatchObject({ path: '/users/:id', methods: ['post'], middlewares: [guard] })
  })

  test('a branched chain is one route per branch', () => {
    const group = new Router({ path: '/users' })
    const base = group.path('/:id')
    const read = base.type('get').handler(one)
    const write = base.type('put').handler(two)
    expect(RouteInspector.inspect(group).routes).toEqual([read, write])
  })

  test('mount() re-bases the finished routes of a group without its own prefix', () => {
    const group = new Router()
    const route = group.path('me').handler(one)
    const bare = group.type('get').handler(one)
    RouteInspector.mount(group, '/users')
    RouteInspector.mount(group, '/ignored')
    expect(RouteInspector.inspect(route).path).toBe('/users/me')
    expect(RouteInspector.inspect(bare).path).toBe('')
    RouteInspector.mount(null, '/x')
  })
})

describe('forms of 2.x', () => {
  const js = { Method: Method as never, Router: Router as never } as { Method: any, Router: any }

  test.each([
    ['verb and options', () => new js.Method('post', { path: '/users', handler: one }), /2\.x form.*new Method\(\{ path: '\/users' \}\)\.type\('post'\).*\.handler\(fn\).*migration/],
    ['second argument', () => new js.Method({ path: '/users' }, {}), /2\.x form/],
    ['handler option', () => new js.Method({ path: '/users', handler: one }), /does not accept `handler`.*\.handler\(fn\)/],
    ['method option', () => new js.Method({ path: '/users', method: 'post' }), /does not accept `method`/],
    ['not an object', () => new js.Method(1), /expects an options object/],
    ['Method.create', () => js.Method.create('post'), /Method\.create\(\.\.\.\) was removed in 3\.0\. Use `Method\.type/],
    ['Router methods', () => new js.Router({ path: '/users', methods: {} }), /new Router\(\{ \.\.\. \}\) does not accept `methods`.*users\.path/],
    ['Router.create', () => js.Router.create(), /Router\.create\(\.\.\.\) was removed/],
    ['Router.builder', () => js.Router.builder(), /Router\.builder\(\.\.\.\) was removed/]
  ])('%s throws a TypeError with the new form', (_name, build, message) => {
    expect(build).toThrow(TypeError)
    expect(build).toThrow(message)
  })

  test('verbs, schemas and handlers are checked where they are declared', () => {
    expect(() => js.Method.type('POST')).toThrow('Unknown HTTP verb "POST"')
    expect(() => js.Method.type([])).toThrow('Unknown HTTP verb')
    expect(() => js.Method.type('post').schema({ name: 'string' })).toThrow('Unsupported schema')
    expect(() => new js.Method({ schema: {} })).toThrow('Unsupported schema')
    expect(() => js.Method.type('post').handler()).toThrow('expects a function')
  })
})

describe('invalid middlewares', () => {
  const js = { Method: Method as never, Router: Router as never, Middleware: Middleware as never } as { Method: any, Router: any, Middleware: any }

  test.each([
    ['an Express style function', () => new js.Method({ path: '/a' }).use(() => {}), /Method\.use\(\.\.\.\): the middleware at position 0 is function.*new Middleware\(\{ name, onRun \}\)/],
    ['undefined in a list', () => new js.Method({ path: '/a' }).use([guard, undefined]), /position 1 is undefined \(a circular import\?\)/],
    ['undefined', () => new js.Method({ path: '/a' }).use(undefined), /position 0 is undefined/],
    ['null', () => new js.Method({ path: '/a' }).use(null), /position 0 is null/],
    ['the use option of a route', () => new js.Method({ use: {} }), /new Method\(\{ use \}\): the middleware at position 0 is a plain object/],
    ['the use option of a group', () => new js.Router({ use: [undefined] }), /new Router\(\{ use \}\): the middleware at position 0/],
    ['an undefined use option of a route', () => new js.Method({ use: undefined }), /new Method\(\{ use \}\): the middleware at position 0 is undefined \(a circular import\?\)/],
    ['an undefined use option of a group', () => new js.Router({ use: undefined }), /new Router\(\{ use \}\): the middleware at position 0 is undefined/],
    ['a null use option of a route', () => new js.Method({ use: null }), /position 0 is null/],
    ['a null use option of a group', () => new js.Router({ use: null }), /position 0 is null/],
    ['a middleware without onRun', () => new js.Middleware({ name: 'x' }), /`onRun` must be a function, got undefined \(middleware "x"\)/],
    ['a middleware without options', () => new js.Middleware(), /`onRun` must be a function/]
  ])('%s is refused where it is declared', (_name, build, message) => {
    expect(build).toThrow(TypeError)
    expect(build).toThrow(message)
  })

  test('a middleware of another copy of the package is accepted', () => {
    const foreign = { name: 'foreign', onRun: guard.onRun }
    expect(RouteInspector.inspect(new js.Method({ path: '/a' }).use(foreign)).middlewares).toEqual([foreign])
  })
})

describe('route methods of plugins', () => {
  test('addMethod adds a typed-by-augmentation step and refuses a taken name', () => {
    const tag = function (this: MethodClass, value: string) { return RouteInspector.extend(this, { tag: value }) }
    RouteInspector.addMethod('routerTestTag', tag)
    RouteInspector.addMethod('routerTestTag', tag)
    const route = (new Method({ path: '/a' }) as unknown as { routerTestTag(value: string): MethodClass }).routerTestTag('x')
    expect(RouteInspector.inspect(route).extensions).toEqual({ tag: 'x' })
    expect(() => RouteInspector.addMethod('routerTestTag', function () { return this })).toThrow('already has a `routerTestTag` method')
    expect(() => RouteInspector.addMethod('handler', tag)).toThrow('already has a `handler` method')
    Reflect.deleteProperty(MethodClass.prototype, 'routerTestTag')
  })
})

describe('instanceof', () => {
  test('tells routes from routers and everything else', () => {
    const route = new Method({ path: '/a' }).handler(one)
    const group = new Router()
    expect([route instanceof MethodClass, group instanceof MethodClass, RouteInspector.isMethod(route), RouteInspector.isMethod(group)]).toEqual([true, false, true, false])
    expect([(group as object) instanceof Router, (route as object) instanceof Router, (null as unknown as object) instanceof Router]).toEqual([true, false, false])
    expect(() => RouteInspector.inspect({} as Method)).toThrow('expected a route')
  })

  test('keeps the usual meaning for subclasses', () => {
    class Tagged extends MethodClass {}
    class Group extends Router {}
    expect([new MethodClass() instanceof Tagged, new Tagged().type('post') instanceof Tagged]).toEqual([false, true])
    expect([new Router() instanceof Group, new Group() instanceof Group]).toEqual([false, true])
  })
})
