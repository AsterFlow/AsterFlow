/**
 * `HookRunner.run` per strategy with 0, 1, 5 and 20 no-op hooks, plus the
 * plugin build and mixin phase costs.
 */
import { bench, group } from 'mitata'
import { AsterFlow } from '../../core/src/index.ts'
import { ClassRegistry, HookRunner, Mixin, MixinPhase, Plugin, type AnyPlugin } from '../../packages/plugin/src/index.ts'
import { createBunRequest } from '../../packages/request/src/index.ts'
import { AsterResponse, HttpErrorBody, isAsterResponse } from '../../packages/response/src/index.ts'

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
    bench(`onRequest short-circuit x${count}`, () => runner.run('onRequest', { request, response, router: undefined, match: undefined }))
    bench(`onResponse sequential x${count}`, () => runner.run('onResponse', { request, response, router: undefined, match: undefined }))
    bench(`onSend pipeline+final x${count}`, () => runner.run('onSend', { request, response }))
    bench(`onFinal settled x${count}`, () => runner.run('onFinal', { request, response }))
  }
})

/** Target class for the mixin phase benchmark. */
class Target {
  /** @returns A constant. */
  value(): number { return 1 }
}

const configured: AnyPlugin = Plugin.create({ name: 'built' }).config({ n: 1 }).decorate('a', 1)
  .on('onRequest', () => {}).on('onSend', () => {}).on('onFinal', () => {})

group('plugin lifecycle', () => {
  bench('ResolvedPlugin build()', () => configured.build({ logger: app.logger }))
  bench('MixinPhase register+lock+upgrade', () => {
    const phase = new MixinPhase(new ClassRegistry())
    phase.register({ name: 'm', mixins: [Mixin.into(Target).overwrite('value', () => 2)] })
    phase.lock()
    phase.upgrade({ instance: new Target(), driver: {}, upgrades: {}, loggers: [] })
  })
})
