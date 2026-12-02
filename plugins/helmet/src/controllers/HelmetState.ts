/**
 * Key of the plugin state on the compiled `AsterResponse` prototype.
 * @internal Used by `HelmetRuntime` and `types/helmetRuntime.ts`; the package does not re-export it.
 */
export class HelmetState {
  /** (Non-enumerable) property of the compiled prototype: one read finds the app state. */
  static readonly KEY: unique symbol = Symbol('asterflow.helmet.state')
}
