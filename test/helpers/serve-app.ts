import express from 'express'
import fastify from 'fastify'
import type { AddressInfo } from 'node:net'
import { AsterFlow, Logger } from '../../core/src/index'
import { adapters } from '../../packages/adapter/src/index'
import type { AnyAdapter } from '../../packages/adapter/src/types/adapter'

/** Adapters an app can be served with. */
export const ADAPTER_NAMES = ['bun', 'node', 'express', 'fastify'] as const
export type AdapterName = typeof ADAPTER_NAMES[number]

/** Logger that prints nothing. */
export class SilentLogger extends Logger {
  protected override createChild(): this { return new SilentLogger() as this }
  protected override write(): void {}
}

type AppOptions = Omit<NonNullable<ConstructorParameters<typeof AsterFlow>[0]>, 'driver' | 'logger'>
type ListeningApp = { listen: (...args: never[]) => Promise<void>, close(options?: { force?: boolean }): Promise<void>, driver: AnyAdapter }

/**
 * Serves an app on an ephemeral port of 127.0.0.1.
 *
 * @param name - Adapter.
 * @param setup - Registers the plugins and the routes.
 * @param options - App options.
 * @returns Port, base URL and `close()` (which drops the open connections).
 */
export async function serveApp(name: AdapterName, setup: (app: AsterFlow) => unknown, options: AppOptions = {}) {
  const app = new AsterFlow({ ...options, driver: adapters[name] as never, logger: new SilentLogger() })
  setup(app as never)
  const target = app as unknown as ListeningApp
  const address = { port: 0, host: '127.0.0.1', hostname: '127.0.0.1' }
  const args = { bun: [address], node: [address], express: [express(), 0, '127.0.0.1'], fastify: [fastify(), address] }[name]
  await Reflect.apply(target.listen, target, args)
  const server = target.driver.server as unknown as { port?: number, address?: () => AddressInfo }
  const port = typeof server.address === 'function' ? server.address().port : server.port!
  return { port, url: `http://127.0.0.1:${port}`, close: () => target.close({ force: true }) }
}
