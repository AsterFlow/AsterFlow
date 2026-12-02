/**
 * What `next(params)` returns at runtime. Only this class continues a chain, so an object
 * a guard returns by mistake (`{ status: 401 }`, a web `Response`) never lets a request through.
 */
export class Continuation {
  constructor(readonly parameters: object) {}
}
