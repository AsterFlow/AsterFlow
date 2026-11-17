import type { Responders } from '@asterflow/response'
import type { MiddlewareOptions } from '../types/mindleware'

export class Middleware<
  Responder extends Responders = Responders,
  const Name extends string = string,
  const Parameters extends Record<string, unknown> = Record<string, unknown>,
> {
  readonly name: Name
  readonly onRun: MiddlewareOptions<Responder, Name, Parameters>['onRun']

  constructor({ name, onRun }: MiddlewareOptions<Responder, Name, Parameters>) {
    this.name = name
    this.onRun = onRun
  }
}
