/**
 * Route lookup cost: static hit, typed dynamic hit (with param parsing) and miss.
 */
import { bench, group } from 'mitata'
import { adapters } from '../../packages/adapter/src/index.ts'
import { Method } from '../../packages/router/src/index.ts'
import { createBenchApp } from '../shared/app.ts'

const app = createBenchApp(adapters.bun)

group('router', () => {
  bench('match static /ping', () => app.routes.match('GET', '/ping'))
  bench('match dynamic /users/42 + parse', () => app.routes.match('GET', '/users/42')?.parse())
  bench('miss /nope', () => app.routes.match('GET', '/nope'))
})

/** App with 200 static and 200 dynamic routes, to see how lookup scales. */
const large = createBenchApp(adapters.bun)
for (let index = 0; index < 200; index++) {
  large.controller(new Method({ path: `/static/r${index}` }).type(Method.GET).handler(({ response }) => response.success({ index })))
  large.controller(new Method({ path: `/dyn${index}/:id/items/:item` }).type(Method.GET).handler(({ response }) => response.success({ index })))
}

group('router (400 routes)', () => {
  bench('match static (last of 200)', () => large.routes.match('GET', '/static/r199'))
  bench('match 2 params (last of 200) + parse', () => large.routes.match('GET', '/dyn199/7/items/9')?.parse())
  bench('miss', () => large.routes.match('GET', '/nope/x/y'))
})
