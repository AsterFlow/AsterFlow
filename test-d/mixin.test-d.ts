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

    // @ts-expect-error -- o overwrite precisa devolver o mesmo tipo do original
    Mixin.into(Greeter).overwrite('greet', () => 1)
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
