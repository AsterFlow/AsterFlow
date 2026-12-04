import { describe, expect, spyOn, test } from 'bun:test'
import { CallbackInfo, ClassRegistry, Mixin, MixinConflictError, MixinPhaseError } from '../packages/plugin/src/index'

class Greeter {
  private prefix = 'Hello'
  greet(name: string): string { return `${this.prefix}, ${name}` }
  async load(value: number): Promise<number> { return value * 2 }
}

class LoudGreeter extends Greeter {
  shout(name: string): string { return this.greet(name).toUpperCase() }
}

const compile = (...mixins: Mixin<Greeter>[]) => {
  const registry = new ClassRegistry()
  mixins.forEach((mixin, index) => registry.register(mixin, `plugin-${index}`))
  registry.lock()
  return registry
}

describe('ClassRegistry', () => {
  test('returns the base class untouched when there are no mixins', () => {
    const registry = new ClassRegistry()
    expect(registry.get(Greeter)).toBe(Greeter)
    const instance = new Greeter()
    registry.upgrade(instance)
    expect(Object.getPrototypeOf(instance)).toBe(Greeter.prototype)
  })

  test('compiled class is a per-registry subclass; the base stays intact', () => {
    const registry = compile(Mixin.into(Greeter).overwrite('greet', (name) => `Hi ${name}`))
    const Compiled = registry.get(Greeter)
    expect(Compiled).not.toBe(Greeter)
    expect(Compiled.name).toBe('Greeter')
    expect(new Compiled().greet('Ana')).toBe('Hi Ana')
    expect(new Compiled()).toBeInstanceOf(Greeter)
    expect(new Greeter().greet('Ana')).toBe('Hello, Ana')
    expect(new ClassRegistry().get(Greeter)).toBe(Greeter)
  })

  test('inject before can change args or cancel', () => {
    const registry = compile(
      Mixin.into(Greeter)
        .inject('greet', 'before', (info) => { info.args[0] = info.args[0].trim() })
        .inject('greet', 'before', (info) => { if (info.args[0] === 'root') info.cancel('denied') })
    )
    const greeter = new (registry.get(Greeter))()
    expect(greeter.greet('  Ana ')).toBe('Hello, Ana')
    expect(greeter.greet(' root ')).toBe('denied')
  })

  test('inject after replaces the return value, sync stays sync and async stays async', async () => {
    const registry = compile(
      Mixin.into(Greeter)
        .inject('greet', 'after', (info) => { info.returnValue = `${info.returnValue}!` })
        .inject('load', 'after', (info) => { info.returnValue = (info.returnValue ?? 0) + 1 })
    )
    const greeter = new (registry.get(Greeter))()
    expect(greeter.greet('Ana')).toBe('Hello, Ana!')
    const loaded = greeter.load(2)
    expect(loaded).toBeInstanceOf(Promise)
    expect(await loaded).toBe(5)
  })

  describe('async inject callbacks', () => {
    class Vault {
      calls: string[] = []
      async read(id: number) { this.calls.push(`read ${id}`); return `secret ${id}` }
      name() { this.calls.push('name'); return 'vault' }
    }
    const vaultWith = (...mixins: Mixin<Vault>[]) => new (compile(...mixins as unknown as Parameters<typeof compile>).get(Vault))()
    const tick = () => new Promise((resolve) => setTimeout(resolve, 1))

    test('cancel() after an await keeps the original and the next callbacks from running', async () => {
      const vault = vaultWith(
        Mixin.into(Vault).inject('read', 'before', async (info) => { await tick(); info.cancel('denied') }),
        Mixin.into(Vault).inject('read', 'before', (info) => { (info.target as Vault).calls.push('second') })
      )
      expect(await vault.read(1)).toBe('denied')
      expect(vault.calls).toEqual([])
    })

    test('a rejected callback rejects the call and the original does not run', async () => {
      const vault = vaultWith(Mixin.into(Vault).inject('read', 'before', async () => { await tick(); throw new Error('auth failed') }))
      await expect(vault.read(1)).rejects.toThrow('auth failed')
      expect(vault.calls).toEqual([])
    })

    test('callbacks are awaited in order and may change the arguments and the result', async () => {
      const vault = vaultWith(Mixin.into(Vault)
        .inject('read', 'before', async (info) => { await tick(); info.args[0] += 1 })
        .inject('read', 'before', async (info) => { info.args[0] *= 10 })
        .inject('read', 'after', async (info) => { await tick(); info.returnValue = `${info.returnValue}!` })
        .inject('read', 'after', (info) => { info.returnValue = info.returnValue?.toUpperCase() }))
      expect(await vault.read(1)).toBe('SECRET 20!')
    })

    test('a cancellation between async callbacks skips the rest', async () => {
      const vault = vaultWith(Mixin.into(Vault)
        .inject('read', 'before', async () => { await tick() })
        .inject('read', 'before', (info) => info.cancel('stopped'))
        .inject('read', 'before', (info) => { (info.target as Vault).calls.push('third') }))
      expect(await vault.read(1)).toBe('stopped')
      expect(vault.calls).toEqual([])
    })

    test('on a synchronous method they fail with the method name', async () => {
      const asyncCallback = (async () => { throw new Error('ignored') }) as never
      expect(() => vaultWith(Mixin.into(Vault).inject('name', 'after', asyncCallback)).name()).toThrow('async inject(after) callback was used on Vault.name(), which is synchronous')
      const before = vaultWith(Mixin.into(Vault).inject('name', 'before', (async () => {}) as never))
      await expect(before.name() as unknown as Promise<string>).rejects.toThrow('async inject(before) callback was used on Vault.name()')
    })
  })

  test('accessors need another field name and a free property', () => {
    expect(() => Mixin.into(Greeter).accessor('late', 'late')).toThrow('needs the name of the field it mirrors')
    expect(() => (Mixin.into(Greeter).accessor as (property: string) => unknown)('late')).toThrow(TypeError)
    expect(() => {
      class Bad extends Mixin.of(Greeter) { @Mixin.accessor('late') accessor late: unknown }
      return Bad
    }).toThrow('needs the name of the field it mirrors')
    expect(() => compile(Mixin.into(Greeter).accessor('greet', 'prefix'))).toThrow('adds the accessor Greeter.greet, which already exists')
  })

  test('around nests by priority (higher is outermost)', () => {
    const calls: string[] = []
    const registry = compile(
      Mixin.into(Greeter, { priority: 10 }).around('greet', function (proceed, name) { calls.push('low'); return proceed(name) }),
      Mixin.into(Greeter, { priority: 2000 }).around('greet', function (proceed, name) { calls.push('high'); return `[${proceed(name)}]` })
    )
    expect(new (registry.get(Greeter))().greet('Ana')).toBe('[Hello, Ana]')
    expect(calls).toEqual(['high', 'low'])
  })

  test('overwrite conflicts: higher priority wins, equal priority throws', () => {
    const winner = compile(
      Mixin.into(Greeter, { priority: 1 }).overwrite('greet', () => 'low'),
      Mixin.into(Greeter, { priority: 9 }).overwrite('greet', () => 'high')
    )
    expect(new (winner.get(Greeter))().greet('x')).toBe('high')

    expect(() => compile(
      Mixin.into(Greeter).overwrite('greet', () => 'a'),
      Mixin.into(Greeter).overwrite('greet', () => 'b')
    )).toThrow(MixinConflictError)
  })

  test('accessor exposes private fields and add() adds unique members', () => {
    const registry = compile(Mixin.into(Greeter).accessor('salutation', 'prefix').add({ wave() { return 'o/' } }))
    const greeter = new (registry.get(Greeter))() as Greeter & { salutation: string, wave(): string }
    greeter.salutation = 'Hey'
    expect(greeter.greet('Ana')).toBe('Hey, Ana')
    expect(greeter.wave()).toBe('o/')

    expect(() => compile(Mixin.into(Greeter).add({ greet() {} }))).toThrow(MixinConflictError)
    expect(() => compile(Mixin.into(Greeter).inject('missing', 'before', () => {}))).toThrow(/does not exist/)
  })

  test('applies to subclasses and upgrades existing instances without touching shared layers', () => {
    const registry = compile(Mixin.into(Greeter).overwrite('greet', (name) => `Yo ${name}`))
    expect(new (registry.get(LoudGreeter))().shout('ana')).toBe('YO ANA')

    const shared = new Greeter()
    const perApp = Object.create(shared) as Greeter
    registry.upgrade(perApp)
    expect(perApp.greet('Ana')).toBe('Yo Ana')
    expect(shared.greet('Ana')).toBe('Hello, Ana')
  })

  test('once: equal mixins of one plugin apply once, those of another plugin still conflict', () => {
    const wave = () => Mixin.into(Greeter, { once: true, name: 'wave' }).add({ wave() { return 'o/' } })
    const registry = new ClassRegistry()
    registry.register(wave(), 'a')
    registry.register(wave(), 'a')
    expect(registry.size).toBe(1)
    registry.register(wave(), 'b')
    expect(() => registry.lock()).toThrow(MixinConflictError)
  })

  test('Mixin.context reads the context of the app that compiled the class', () => {
    const registry = compile(Mixin.into(Greeter).add({ wave() { return 'o/' } }))
    const greeter = new (registry.get(Greeter))()
    expect(Mixin.context(greeter, 'demo')).toBeUndefined()
    registry.bindContext((owner) => ({ owner }))
    expect(Mixin.context(greeter, 'demo')).toEqual({ owner: 'demo' } as never)
    expect(Mixin.context(greeter, { name: 'other' } as never)).toEqual({ owner: 'other' } as never)
    expect(Mixin.context(new Greeter(), 'demo')).toBeUndefined()
    class Foreign { static [Mixin.REGISTRY] = 1 }
    expect(Mixin.context(new Foreign(), 'demo')).toBeUndefined()
  })

  test('register after lock throws', () => {
    const registry = compile()
    expect(() => registry.register(Mixin.into(Greeter), 'late')).toThrow(MixinPhaseError)
    expect(() => registry.register(Mixin.into(Greeter), 'late')).toThrow(/before listen/)
  })
})

describe('Mixin decorators (stage 3)', () => {
  test('builds the same operations as the programmatic API', () => {
    @Mixin.target(Greeter, { priority: 5 })
    class Polite extends Mixin.of(Greeter) {
      @Mixin.accessor('prefix') accessor salutation = ''
      @Mixin.inject('greet', 'before') trim(info: CallbackInfo<[string]>) { info.args[0] = info.args[0].trim() }
      @Mixin.around('greet') wrap(proceed: (name: string) => string, name: string) { return `${proceed(name)}.` }
      @Mixin.overwrite('load') async double(value: number) { return value * 10 }
      bow() { return `${this.salutation}!` }
    }

    const mixin = Mixin.from(Polite)
    expect(mixin.priority).toBe(5)
    expect(mixin.name).toBe('Polite')
    expect(mixin.operations.map((op) => op.kind).sort()).toEqual(['accessor', 'add', 'around', 'inject', 'overwrite'])

    const registry = new ClassRegistry()
    registry.register(Polite, 'polite')
    registry.lock()
    const greeter = new (registry.get(Greeter))() as Greeter & { bow(): string }
    expect(greeter.greet('  Ana ')).toBe('Hello, Ana.')
    expect(greeter.bow()).toBe('Hello!')
    expect(Mixin.is(Polite)).toBe(true)
    expect(Mixin.is(Greeter)).toBe(false)
    expect(() => Mixin.from(Greeter)).toThrow(/not a mixin/)
  })
})

describe('mixins applied per app', async () => {
  const { AsterFlow, AsterFlowInstance } = await import('../core/src/index')
  const { Plugin } = await import('../packages/plugin/src/index')
  const { Adapter, Runtime } = await import('../packages/adapter/src/index')
  const { AsterResponse } = await import('../packages/response/src/index')
  const { Request } = await import('../packages/request/src/index')
  const { Method, Routes } = await import('../packages/router/src/index')
  const { multipartPlugin, MultipartParser, MultipartError, ErrorCodes } = await import('../plugins/multipart/src/index')

  const driver = new Adapter({ runtime: Runtime.Node, listen: () => {} })
  const makeApp = () => new AsterFlow({ driver }).controller(
    new Method({ path: '/hello' }).handler(({ response }) => response.success({ ok: true }))
  )
  const call = (app: ReturnType<typeof makeApp>, path = '/hello', init: RequestInit = {}) => {
    const raw = new globalThis.Request(`http://local${path}`, init)
    const request = new (app.classes.get(Request))(raw as never, {
      getBody: () => raw.body,
      getHeaders: () => Object.fromEntries(raw.headers),
      getMethod: () => raw.method,
      getPathname: () => new URL(raw.url).pathname
    })
    return app.driver.dispatch(request as never, (response) => response)
  }
  const listen = (app: ReturnType<typeof makeApp>) => Reflect.apply(app.listen, app, [{}])

  @Mixin.target(AsterResponse)
  class Stamp extends Mixin.of(AsterResponse) {
    @Mixin.inject('success', 'before') stamp(info: CallbackInfo<[Record<string, unknown>]>) {
      info.args[0] = { ...info.args[0], stamped: true }
    }
    stamped() { return true }
  }
  const stampPlugin = Plugin.create({ name: 'stamp' }).mixin(Stamp)

  test('only the app that used the plugin is rewritten', async () => {
    const withMixin = makeApp().use(stampPlugin)
    const plain = makeApp()
    await listen(withMixin)
    await listen(plain)

    expect((await call(withMixin))?.body).toEqual({ ok: true, stamped: true })
    expect((await call(plain))?.body).toEqual({ ok: true })
    expect(new AsterResponse().success({ ok: true }).body).toEqual({ ok: true })
    expect(driver.classes.get(AsterResponse)).toBe(AsterResponse)
  })

  test('core internals are overridable and loggers are upgraded', async () => {
    const seen: string[] = []
    const app = makeApp().use(Plugin.create({ name: 'trace' }).mixin(
      Mixin.into(AsterFlowInstance)
        .inject('handle', 'before', (info) => { seen.push((info.args[0] as InstanceType<typeof Request>).getPathname()) })
    ))
    await listen(app)
    await call(app, '/hello')
    await call(app, '/missing')
    expect(seen).toEqual(['/hello', '/missing'])
  })

  test('Routes.match can be wrapped, once across listen/close cycles', async () => {
    const seen: string[] = []
    const app = makeApp().use(Plugin.create({ name: 'routes' }).mixin(
      Mixin.into(Routes).around('match', (proceed, method, path) => { seen.push(path); return proceed(method, path) })
    ))
    for (let cycle = 1; cycle <= 2; cycle++) {
      await listen(app)
      expect((await call(app))?.getStatus()).toBe(200)
      expect(seen).toEqual(Array(cycle).fill('/hello'))
      await app.close()
    }
  })

  test('use() after listen() with mixins throws', async () => {
    const app = makeApp()
    await listen(app)
    expect(() => app.use(stampPlugin)).toThrow(MixinPhaseError)
    expect(() => app.use(stampPlugin)).toThrow(/before listen/)
  })

  test('use() after listen() throws for a plugin without mixins too', async () => {
    const app = makeApp()
    await listen(app)
    const late = Plugin.create({ name: 'late' }).decorate('tag', 'x').on('onRequest', () => {})
    expect(() => app.use(late)).toThrow('Cannot use the plugin "late" after listen()')
    expect(app.plugin(late)).toBeUndefined()
  })

  test('plugin classes (MultipartParser) can be rewritten for one app', async () => {
    const boundary = '----mx'
    const body = `--${boundary}\r\nContent-Disposition: form-data; name="avatar"; filename="a.exe"\r\nContent-Type: image/png\r\n\r\nMZ\r\n--${boundary}--\r\n`
    const upload = (app: ReturnType<typeof makeApp>) => call(app, '/upload', {
      method: 'POST', body, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }
    })
    const route = () => new Method({ path: '/upload', methods: ['post'] }).handler(({ response }) => response.success({ ok: true }))
    const blocked = makeApp().controller(route()).use(multipartPlugin).use(Plugin.create({ name: 'no-exe' }).mixin(
      Mixin.into(MultipartParser).inject('checkFile', 'after', (info) => {
        const [, extension] = info.args as [unknown, string]
        if (extension === '.exe') info.returnValue = new MultipartError('No executables', ErrorCodes.INVALID_EXTENSION)
      })
    ))
    const open = makeApp().controller(route()).use(multipartPlugin)
    await listen(blocked)
    await listen(open)

    const muted = spyOn(console, 'error').mockImplementation(() => {})
    expect((await upload(blocked))?.getStatus()).toBe(415)
    muted.mockRestore()
    expect((await upload(open))?.getStatus()).toBe(200)
  })

  test('multipart helpers come from the MultipartRequest mixin (not per-request closures)', async () => {
    const { mkdtemp, readdir, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dir = await mkdtemp(join(tmpdir(), 'asterflow-mixin-'))
    const boundary = '----helpers'
    const body = `--${boundary}\r\nContent-Disposition: form-data; name="avatar"; filename="../../evil.png"\r\nContent-Type: image/png\r\n\r\nPNG\r\n--${boundary}--\r\n`

    let seen: unknown
    const app = makeApp().use(multipartPlugin).controller(new Method({ path: '/save', methods: ['post'] })
      .multipart({ avatar: { required: true } })
      .handler(async ({ request, response }) => {
        seen = {
          own: Object.hasOwn(request, 'getFile'),
          name: request.getFile('avatar').filename,
          saved: await request.saveAll?.(dir)
        }
        return response.success({ ok: true })
      }))
    await listen(app)

    const result = await call(app, '/save', { method: 'POST', body, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } })
    expect(result?.getStatus()).toBe(200)
    expect(seen).toEqual({ own: false, name: 'evil.png', saved: [join(dir, 'evil.png')] })
    expect(await readdir(dir)).toEqual(['evil.png'])
    await rm(dir, { recursive: true, force: true })
  })
})
