import { AsterResponse } from '@asterflow/response'
import { CallbackInfo, ClassRegistry, Mixin, Plugin } from '@asterflow/plugin'
import { describe, expect, test } from 'tstyche'

class Greeter {
  greet(name: string): string { return name }
  async load(value: number): Promise<number> { return value }
}

describe('Mixin types', () => {
  test('programmatic API infers args and return of the target method', () => {
    Mixin.into(Greeter)
      .overwrite('greet', function (name) {
        expect(name).type.toBe<string>()
        expect(this).type.toBe<Greeter>()
        return name
      })
      .around('load', (proceed, value) => {
        expect(value).type.toBe<number>()
        expect(proceed).type.toBe<(value: number) => Promise<number>>()
        return proceed(value)
      })
      .inject('load', 'after', (info) => {
        expect(info).type.toBe<CallbackInfo<[value: number], number>>()
      })

    // @ts-expect-error -- overwrite returns the same type as the original
    Mixin.into(Greeter).overwrite('greet', () => 1)
  })

  test('inject accepts an async callback only for a method that returns a promise', () => {
    const mixin = Mixin.into(Greeter)
    mixin.inject('load', 'before', async (info) => { info.cancel(1) })
    mixin.inject('load', 'before', (info) => info.cancel(1))
    mixin.inject('greet', 'before', (info) => { info.args[0] = 'x' })
    mixin.inject('greet', 'before', (info) => info.cancel('x'))
    // A protected method is only known by name: both forms are accepted and checked at runtime.
    mixin.inject('hidden', 'before', async () => {})
    mixin.inject('hidden', 'before', () => {})
    // @ts-expect-error -- greet() is synchronous: nothing would wait for the callback
    mixin.inject('greet', 'before', async () => {})
    // @ts-expect-error -- greet() is synchronous: nothing would wait for the callback
    mixin.inject('greet', 'after', async () => {})
  })

  test('an accessor needs the field it mirrors', () => {
    expect(Mixin.into(Greeter).accessor).type.toBeCallableWith('alias', 'prefix')
    expect(Mixin.into(Greeter).accessor).type.not.toBeCallableWith('alias')
    expect(Mixin.accessor).type.not.toBeCallableWith()
  })

  test('Mixin.of types `this` as the target instance', () => {
    class Base extends Mixin.of(AsterResponse) {}
    expect(new Base()).type.toBeAssignableTo<AsterResponse>()
  })

  test('registry keeps the class type and plugins accept mixins', () => {
    expect(new ClassRegistry().get(AsterResponse)).type.toBe<typeof AsterResponse>()
    expect(Plugin.create({ name: 'x' }).mixin(Mixin.into(Greeter))).type.toBeAssignableTo<Plugin>()
  })
})
