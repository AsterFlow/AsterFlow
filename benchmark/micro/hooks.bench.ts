/**
 * `HookRunner.run` per event with 0, 1, 5 and 20 no-op hooks, plus the
 * plugin build and class registry costs.
 */
import { bench, group } from 'mitata'
import { AsterFlow } from '../../core/src/index.ts'
import { ClassRegistry, HookRunner, Mixin, Plugin, type AnyPlugin } from '../../packages/plugin/src/index.ts'
import { AsterResponse, HttpErrorBody, isAsterResponse } from '../../packages/response/src/index.ts'
import { request as createBunRequest } from '../../core/src/runtime/bun.ts'

const app = new AsterFlow()
const COUNTS = [0, 1, 5, 20] as const

/**
 * Builds a runner with `count` plugins, each with one no-op hook on every measured event.
 *
 * @param count - Number of hooks per event.
 * @returns The runner.
 */
function createRunner(count: number): HookRunner {
  const runner = new HookRunner({
    instance: app,
    isResponse: isAsterResponse,
    createErrorResponse: (error) => new AsterResponse().internalServerError(HttpErrorBody.internal(error))
  })
  for (let index = 0; index < count; index++) {
    const plugin = Plugin.create({ name: `p${index}` })
      .on('onRequest', () => {})
      .on('onResponse', () => {})
      .on('onSend', () => {}, { final: index === count - 1 })
      .on('onFinal', () => {})
    runner.add(plugin.build({ logger: app.logger }))
  }
  return runner
}

const request = createBunRequest(new Request('http://bench/ping'))
const response = new AsterResponse()

group('hooks', () => {
  for (const count of COUNTS) {
    const runner = createRunner(count)
    bench(`onRequest x${count}`, () => runner.run('onRequest', { request, response, router: undefined, match: undefined }))
    bench(`onResponse x${count}`, () => runner.run('onResponse', { request, response, router: undefined, match: undefined }))
    bench(`onSend x${count}`, () => runner.run('onSend', { request, response }))
    bench(`onFinal x${count}`, () => runner.run('onFinal', { request, response }))
  }
})

/** Target class for the class registry benchmark. */
class Target {
  /** @returns A constant. */
  value(): number { return 1 }
}

const configured: AnyPlugin = Plugin.create({ name: 'built' }).config({ n: 1 }).decorate('a', 1)
  .on('onRequest', () => {}).on('onSend', () => {}).on('onFinal', () => {})

group('plugin lifecycle', () => {
  bench('ResolvedPlugin build()', () => configured.build({ logger: app.logger }))
  bench('ClassRegistry register+lock+upgrade', () => {
    const registry = new ClassRegistry()
    registry.register(Mixin.into(Target).overwrite('value', () => 2), 'm')
    registry.lock()
    registry.upgrade(new Target(), {}, {})
  })
})
