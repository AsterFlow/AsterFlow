export { Plugin } from './controllers/Plugin'
export { PluginConfigError } from './controllers/PluginConfigError'
export { PluginState } from './controllers/PluginState'
export { CallbackInfo } from './mixin/CallbackInfo'
export { MixinConflictError } from './mixin/ClassRegistry'
export { Mixin } from './mixin/Mixin'
export { MixinPhaseError } from './mixin/MixinPhase'

/* Used by the core and the official plugins; not covered by SemVer (`@internal`). */
export { HookRunner } from './controllers/HookRunner'
export type { ResolvedPlugin } from './controllers/ResolvedPlugin'
export { ClassRegistry } from './mixin/ClassRegistry'
export { MixinPhase } from './mixin/MixinPhase'
export { assertKnownOptions, mergeDefined } from './utils'

export type { InjectAt, MixinOptions } from './types/mixin'
export type {
  FinalHookInput,
  HookArgs,
  HookEvent,
  HookHandler,
  HookOptions,
  HookResult,
  HookRoute,
  HookRouteMatch,
  LifecycleHookEvent,
  RequestHookEvent,
  RequestHookInput
} from './types/hooks'
export type {
  AnyAsterRequest,
  AnyPlugin,
  AnyResolvedPlugin,
  InferConfigArgument,
  InferPluginContext,
  InferPluginExtension,
  InferPluginProps,
  PluginContext,
  PluginHookArgs,
  PluginLogger,
  PluginProps,
  PluginRegistry,
  Runtime,
  UseConfigArgs
} from './types/plugin'

/* Named by the types of a `Plugin` chain: an exported plugin needs them in its declaration file. */
export type { DefaultPluginProps, PatchProps } from './types/plugin'
