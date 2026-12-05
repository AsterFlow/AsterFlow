/** Kitchen sink served by a real Node process: bundled and started by `KitchenNodeProcess`. */
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createKitchenSink } from '../../../benchmark/apps/kitchen-sink/app'

const { app } = createKitchenSink({ proxyTarget: process.env.PROXY_TARGET, directory: process.env.APP_DIRECTORY })
await app.listen({ port: 0, hostname: '127.0.0.1' })
process.on('SIGTERM', () => { void app.close({ force: true }).then(() => process.exit(0)) })
console.log(`PORT ${((app.adapter.server as unknown as Server).address() as AddressInfo).port}`)
